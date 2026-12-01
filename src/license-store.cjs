'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { getMachineCode, verifyLicense } = require('./license.cjs');
const embeddedKey = require('./license-public-key.cjs');

const dayMs = 86_400_000;
const maxBytes = 16 * 1024;

function invalid(reason, machineCode = null) {
  return { ok: false, reason, employeeId: null, expiresAt: null, daysLeft: null, machineCode };
}

async function readSmall(file) {
  const handle = await fs.open(file, 'r');
  try {
    if (!(await handle.stat()).isFile()) return null;
    const buffer = Buffer.alloc(maxBytes + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    return size > maxBytes ? null : buffer.toString('utf8', 0, size);
  } finally {
    await handle.close();
  }
}

async function writeAtomic(file, text) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  const handle = await fs.open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

function createLicenseStore({ userData, runData, isPackaged, env = process.env, machine = getMachineCode, now = Date.now }) {
  const publicKey = isPackaged ? embeddedKey : env.JIAJIAN_TEST_PUBLIC_KEY || embeddedKey;
  const fallback = isPackaged ? undefined : env.JIAJIAN_TEST_LICENSE;
  const certificate = path.join(userData, 'license.jjlicense');
  const clockFile = path.join(runData, 'license-clock.json');
  let pending = Promise.resolve();
  let machineCode;

  async function verify(selectedFile) {
    try {
      machineCode ??= await machine();
    } catch {
      return invalid('machine-unavailable');
    }
    try {
      let text;
      try {
        text = await readSmall(selectedFile ?? certificate);
      } catch (error) {
        if (error.code !== 'ENOENT' || selectedFile !== undefined) throw error;
        if (!fallback) return invalid('missing', machineCode);
        text = fallback;
      }
      const current = now();
      const result = { ...verifyLicense(text, { publicKey, machineCode, now: current }), machineCode };
      if (!result.ok) return result;
      let previous = 0;
      try {
        previous = JSON.parse(await readSmall(clockFile));
        if (!Number.isSafeInteger(previous) || previous < 0) return invalid('storage-error', machineCode);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (previous - current > dayMs) return invalid('clock-rollback', machineCode);
      // Keep the high-water mark so repeated sub-day adjustments cannot walk it backwards.
      if (current > previous) await writeAtomic(clockFile, String(current));
      if (selectedFile !== undefined) await writeAtomic(certificate, text);
      return result;
    } catch {
      return invalid('storage-error', machineCode);
    }
  }

  function check(file) {
    pending = pending.then(() => verify(file));
    return pending;
  }
  return { check: () => check(), importFile: file => check(file) };
}

// Node timers use signed 32-bit milliseconds; long licenses rearm after each bounded interval.
function createExpiryTimer(check, { now = Date.now, set = setTimeout, clear = clearTimeout } = {}) {
  let timer;
  let expires = Infinity;
  function cancel() {
    clear(timer);
    timer = undefined;
    expires = Infinity;
  }
  return {
    cancel,
    schedule(date) {
      cancel();
      expires = Date.parse(date + 'T00:00:00Z');
      timer = set(check, Math.min(2_147_483_647, Math.max(1, expires - now())));
      timer.unref?.();
    },
    due: () => now() >= expires,
  };
}

module.exports = { createLicenseStore, createExpiryTimer };