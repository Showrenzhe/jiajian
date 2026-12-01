'use strict';
const { exportQueue: queueMessages } = require('./ui/messages-zh-cn.js');

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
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
} = require('./export-queue-files.cjs');

const { canDecodeVideo } = require('./export-encoding.cjs');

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
function createExportQueue(
  dataDirectory,
  {
    render,
    origin = () => null,
    authorize = async () => {},
    relocate,
    remember = async () => {},
    publish = noReplace,
    decodeVideo = canDecodeVideo,
    confirmOutput,
    identifyDirectory = directoryIdentity,
  } = {},
) {
  const root = path.join(dataDirectory, 'export-queue');
  const preference = path.join(dataDirectory, 'export-settings.json');
  const preferences = serial(),
    active = new Set();
  const confirmed = new WeakSet();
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
      ![1, 2].includes(batch.version) ||
      !Array.isArray(batch.items) ||
      batch.items.length > 1000 ||
      batch.items.some(
        (i) =>
          !uuid.test(i.id) ||
          !uuid.test(i.proof) ||
          (i.transferring !== undefined && !uuid.test(i.transferring)) ||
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
      version: 2,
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
        await writeJSON(
          planFile(id, item),
          { plan, selection, seed: batchRandom?.seed, algorithm: batchRandom?.algorithm },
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
  const work = (batch, item) => path.join(folder(batch.id), item.id);
  const legacyWork = (batch, item) => path.join(batch.directory, '.jj-export-' + batch.id + '-' + item.id);
  const transfer = (batch, item) => path.join(batch.directory, '.jj-transfer-' + item.proof);
  async function stage(directory, item, createNew) {
    const marker = path.join(directory, item.proof);
    if (createNew) {
      const created = await fs.mkdir(directory, { mode: 0o700 }).then(() => true, error => {
        if (error.code !== 'EEXIST') throw error;
        return false;
      });
      if (created) {
        try {
          // mkdir commits the whole token in one operation, even on a full volume.
          await fs.mkdir(marker, { mode: 0o700 });
        } catch (error) {
          await fs.rmdir(directory).catch(() => {}); // Only an empty, newly created directory.
          throw error;
        }
      }
    }
    if (!(await fs.lstat(directory)).isDirectory()) throw Error(queueMessages.invalidOwner);
    await canonicalDirectory(directory);
    if (!(await fs.lstat(marker).catch(absent))?.isDirectory()) throw Error(queueMessages.invalidOwner);
    return directory;
  }
  async function cleanup(directory, item, transferToken) {
    try {
      await stage(directory, item, false);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      // A crash may fall between creating a directory and adding its owner token.
      // Only private work or a journaled transfer can reach here. rmdir refuses
      // to remove any unverified contents, including links and foreign files.
      if (error.message === queueMessages.invalidOwner && (await fs.lstat(directory)).isDirectory()) {
        await canonicalDirectory(directory);
        if (!(await fs.readdir(directory)).length) {
          await fs.rmdir(directory);
          return;
        }
      }
      throw error;
    }
    if (!transferToken) {
      await fs.rm(directory, { recursive: true, force: true });
      return;
    }
    // Only the two names leased for this copy belong to us on the public volume.
    await fs.rm(path.join(directory, 'publish-' + transferToken + '.tmp'), { force: true });
    await fs.rmdir(path.join(directory, item.proof));
    await fs.rmdir(directory).catch(error => {
      if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
    });
  }
  async function matches(file, digest, signal) {
    const info = await fs.lstat(file).catch(absent);
    return Boolean(info?.isFile() && info.size === digest.size && equal(await fingerprint(file, signal), digest));
  }
  async function verifiedRename(batch, item, signal) {
    const names = await json(renameFile(batch.id, item.id), 4096).catch(absent);
    for (const name of Array.isArray(names) ? names : []) {
      if (
        typeof name === 'string' &&
        path.basename(name) === name &&
        !/[<>:"/\\|?*\x00-\x1f]/.test(name) &&
        path.extname(name).toLowerCase() === '.' + item.extension &&
        (await matches(path.join(batch.directory, name), item.digest, signal))
      ) return name;
    }
    return null;
  }
  const result = (batch, item) => ({
    index: item.index,
    batchId: batch.id,
    entryId: item.id,
    name: path.basename(output(batch, item)),
    path: output(batch, item),
    ...item.renderInfo,
    ...(item.retainedOutput && { retainedOutput: true }),
  });
  // Only called inside the single publication writer, including recovery.
  async function settle(batch, item, signal) {
    if (item.status === 'done' || item.status === 'pending') return;
    await checkDestination(batch);
    const directory = work(batch, item),
      media = path.join(directory, 'encoded.' + item.extension);
    if (item.status === 'staged') {
      while (item.suffix <= 10000) {
        const destination = output(batch, item);
        if (item.reserved && (await matches(destination, item.digest, signal))) break;
        if (await fs.lstat(destination).catch(absent)) {
          item.suffix++;
          item.reserved = false;
          await save(batch);
          continue;
        }
        await stage(directory, item, false);
        if (!(await matches(media, item.digest, signal))) throw Error(queueMessages.invalidStaging);
        item.reserved = true;
        await save(batch);
        try {
          const scratch = transfer(batch, item);
          let copying = false;
          try {
            await publish(media, destination, async token => {
              if (await fs.lstat(scratch).catch(absent)) throw Error(queueMessages.invalidOwner);
              item.transferring = token;
              await save(batch);
              copying = true;
              return stage(scratch, item, true);
            });
          } finally {
            if (copying) {
              await cleanup(scratch, item, item.transferring);
              delete item.transferring;
              await save(batch);
            }
          }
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
    if (!(await matches(output(batch, item), item.digest, signal))) {
      const renamed = await verifiedRename(batch, item, signal);
      if (renamed) {
        item.renamedName = renamed;
        await save(batch);
        return settle(batch, item, signal);
      }
      item.status = 'staged';
      item.recorded = false;
      delete item.renamedName;
      await save(batch);
      return settle(batch, item, signal);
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
    item.status = 'done';
    await save(batch);
    await cleanup(work(batch, item), item);
  }
  async function checkDestination(batch) {
    const current = await identifyDirectory(batch.directory);
    if (current.canonical !== batch.identity.canonical) throw Error(queueMessages.outputReplaced);
    if (batch.volumeProof) {
      if (!(await ownsVolumeMarker(batch))) throw Error(queueMessages.outputReplaced);
      batch.identity = current;
    } else if (current.key !== batch.identity.key || (current.needsMarker && !confirmed.has(batch))) {
      throw Error(queueMessages.outputReplaced);
    }
  }
  async function confirmDestination(batch, initial, signal) {
    if (!batch.identity.needsMarker || batch.volumeProof) return true;
    if (!initial) {
      if (!confirmOutput) throw Error(queueMessages.outputReplaced);
      const selected = await confirmOutput(batch.directory);
      if (!selected) return false;
      const granted = await identifyDirectory(selected);
      const current = await identifyDirectory(batch.directory);
      if (granted.canonical !== batch.identity.canonical ||
          granted.canonical !== current.canonical || granted.key !== current.key)
        throw Error(queueMessages.outputReplaced);
      if (current.key !== batch.identity.key) {
        // Weak-ID servers may report new mount metadata after reconnecting.
        // The explicit grant and every previously completed file must agree.
        for (const item of batch.items.filter(row => row.status === 'done')) {
          if (await matches(output(batch, item), item.digest, signal)) continue;
          const renamed = await verifiedRename(batch, item, signal);
          if (!renamed) throw Error(queueMessages.outputReplaced);
          item.renamedName = renamed;
        }
        batch.identity = current;
        await save(batch);
      }
    }
    confirmed.add(batch);
    return true;
  }
  async function migrateStaging(batch, signal) {
    for (const item of batch.items) {
      const old = legacyWork(batch, item);
      const exists = await fs.lstat(old).catch(absent);
      if (exists) {
        const legacyMarker = path.join(old, 'owner');
        await canonicalDirectory(old);
        if (!exists.isDirectory() || !(await fs.lstat(legacyMarker)).isFile() ||
            (await fs.readFile(legacyMarker, 'utf8')) !== item.proof) throw Error(queueMessages.invalidOwner);
      }
      if (['staged', 'published'].includes(item.status)) {
        const delivered = (item.reserved || item.status === 'published') &&
          (await matches(output(batch, item), item.digest, signal) || await verifiedRename(batch, item, signal));
        const name = 'encoded.' + item.extension;
        const privateFile = path.join(work(batch, item), name);
        if (!delivered && !(await matches(privateFile, item.digest, signal))) {
          const previous = path.join(old, name);
          if (exists && await matches(previous, item.digest, signal)) {
            await stage(work(batch, item), item, true);
            await fs.rm(privateFile, { force: true });
            await fs.copyFile(previous, privateFile, fs.constants.COPYFILE_EXCL);
            if (!(await matches(privateFile, item.digest, signal))) throw Error(queueMessages.copyIncomplete);
          } else {
            // v1 interrupted before a complete render could be recovered.
            item.status = 'pending';
            item.reserved = false;
            item.recorded = false;
            delete item.renamedName;
            await save(batch);
          }
        }
      }
      if (exists) await fs.rm(old, { recursive: true, force: true });
    }
    if (batch.volumeProof) {
      // Journal before unlinking. A restart can finish removing only the
      // original v1 receipt, after the user confirms the destination again.
      batch.oldVolumeProof = batch.volumeProof;
      delete batch.volumeProof;
      confirmed.add(batch);
    }
    batch.version = 2;
    await save(batch);
  }
  // Check every surviving copy against the journal before accepting a completed
  // item. A hash only proves decodability after these exact bytes have decoded.
  async function recoverVideo(batch, item, signal) {
    let delivered = (item.reserved || item.status !== 'staged') && await matches(output(batch, item), item.digest, signal);
    if (!delivered) {
      const renamed = await verifiedRename(batch, item, signal);
      if (renamed) {
        item.renamedName = renamed;
        delivered = true;
        await save(batch);
      }
    }
    const privateFile = path.join(work(batch, item), 'encoded.mp4');
    if (!delivered && await fs.lstat(work(batch, item)).catch(absent)) await stage(work(batch, item), item, false);
    const candidate = delivered ? output(batch, item) : privateFile;
    if ((delivered || await matches(privateFile, item.digest, signal)) && item.digest.size > 0 &&
        (item.decodedSha256 === item.digest.sha256 || await decodeVideo(candidate, signal))) {
      if (item.decodedSha256 !== item.digest.sha256) {
        item.decodedSha256 = item.digest.sha256;
        await save(batch);
      }
      if (delivered || item.status === 'staged') return;
      item.status = 'staged';
    } else {
      item.status = 'pending';
      item.verifyRemake = true;
      delete item.digest;
      delete item.decodedSha256;
    }
    // A different file at the old public name may belong to the user. Publication
    // will pick a free name, and the same history entry will follow the remake.
    if (await fs.lstat(output(batch, item)).catch(absent)) item.retainedOutput = true;
    delete item.renamedName;
    item.reserved = false;
    item.recorded = false;
    await save(batch);
  }
  async function reconcile(batch, interactive, signal, verified) {
    // Listing reads only the private journal, except for cleaning a v2 transfer
    // whose lease was interrupted. The user starts all media checks with Resume.
    if (!interactive && (batch.version === 1 || !batch.items.some(item => item.transferring))) return;
    await checkDestination(batch);
    if (batch.version === 1) await migrateStaging(batch, signal);
    if (interactive && batch.oldVolumeProof) {
      if (await ownsVolumeMarker({ ...batch, volumeProof: batch.oldVolumeProof })) await fs.unlink(markerPath(batch));
      delete batch.oldVolumeProof;
      await save(batch);
    }
    const errors = new Map();
    for (const item of batch.items) {
      // A killed cross-volume copy can leave an owned transfer directory.
      if (item.transferring) {
        await cleanup(transfer(batch, item), item, item.transferring);
        delete item.transferring;
        await save(batch);
      }
      if (!interactive) continue;
      if (item.extension === 'mp4' && item.status !== 'pending') {
        signal?.throwIfAborted();
        await recoverVideo(batch, item, signal);
      }
      if (item.status === 'done') {
        verified.push(result(batch, item));
        await cleanup(work(batch, item), item);
        continue;
      }
      if (item.status === 'pending') continue;
      try {
        await settle(batch, item, signal);
      } catch (error) {
        signal?.throwIfAborted();
        errors.set(item.index, error.message);
      }
      if (['published', 'done'].includes(item.status)) verified.push(result(batch, item));
    }
    return errors;
  }
  async function run(id, { signal, onUpdate = () => {}, initial = false } = {}) {
    if (active.size) throw Error(queueMessages.running);
    active.add(id);
    const verified = [];
    try {
      const batch = await load(id);
      if (!(await confirmDestination(batch, initial, signal))) {
        return { results: verified, failures: [], cancelled: true };
      }
      const failures = await reconcile(batch, true, signal, verified);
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
          folder(id),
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
            await cleanup(work(batch, item), item);
            const directory = await stage(work(batch, item), item, true);
            const temporary = path.join(directory, 'encoded.' + item.extension);
            const rendered = await render(plan, temporary, {
              encoder: batch.config.encoder,
              signal,
              onProgress: (seconds) => progress(Math.min(0.99, seconds / plan.duration)),
            });
            const { actualEncoder, fallbackReason, normalizationNotice } = rendered;
            if (item.verifyRemake && !await decodeVideo(temporary, signal)) throw Error(queueMessages.invalidVideo);
            const digest = await fingerprint(temporary, signal);
            signal?.throwIfAborted();
            await writer(async () => {
              item.renderInfo = { actualEncoder, fallbackReason, normalizationNotice };
              item.digest = digest;
              if (item.verifyRemake) {
                item.decodedSha256 = digest.sha256;
                delete item.verifyRemake;
              }
              item.status = 'staged';
              await save(batch);
              await settle(batch, item);
            });
          } catch (error) {
            if (!signal?.aborted) failures.set(item.index, error.message);
            if (item.status === 'pending') await cleanup(work(batch, item), item);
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
    } catch (error) {
      if (signal?.aborted) return { results: verified, failures: [], cancelled: true };
      throw error;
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
module.exports = { createExportQueue, settings };
