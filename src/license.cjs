'use strict';

const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify, TextDecoder } = require('node:util');
const messages = require('./ui/messages-zh-cn.js');

const execFileAsync = promisify(execFile);
const DAY_MS = 86_400_000;
const MAX_LICENSE_BYTES = 16 * 1024;
const guidLine = /^\s*MachineGuid[ \t]+REG_SZ[ \t]+([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})[ \t]*\r?$/im;

async function getMachineCode() {
  let guid;
  try {
    const { stdout } = await execFileAsync('reg', [
      'query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64',
    ], { windowsHide: true, timeout: 5_000, maxBuffer: 64 * 1024 });
    guid = guidLine.exec(stdout)?.[1];
  } catch {
    // Registry errors can contain machine identifiers. Return only the localized error.
  }
  if (!guid) throw new Error(messages.license.machineUnavailable);
  const hex = crypto.createHash('sha256').update('jiajian-v1|' + guid).digest('hex');
  return hex.slice(0, 20).toUpperCase().match(/.{4}/g).join('-');
}

function isValidMachineCode(value) {
  return typeof value === 'string' && value.length === 24 && /^(?:[A-F0-9]{4}-){4}[A-F0-9]{4}$/.test(value);
}

function isValidEmployeeId(value) {
  return typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]{0,63}$/u.test(value) &&
    !/[. ]$/.test(value) && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/iu.test(value);
}

function hasExactKeys(object, keys) {
  return object !== null && typeof object === 'object' && !Array.isArray(object) &&
    Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key));
}

function decodeBase64(text) {
  if (typeof text !== 'string' || !text.length) return null;
  const bytes = Buffer.from(text, 'base64');
  return bytes.toString('base64') === text ? bytes : null;
}

function parseUtcDay(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text) || text.startsWith('0000')) return NaN;
  const date = new Date(text + 'T00:00:00.000Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== text) return NaN;
  return date.getTime() / DAY_MS;
}

function failure(reason) {
  return { ok: false, reason, employeeId: null, expiresAt: null, daysLeft: null };
}

function verifyLicense(fileText, { publicKey, machineCode, now = new Date() } = {}) {
  if (typeof fileText !== 'string' || fileText.length > MAX_LICENSE_BYTES ||
      Buffer.byteLength(fileText, 'utf8') > MAX_LICENSE_BYTES) return failure('bad-format');
  let envelope;
  try {
    envelope = JSON.parse(fileText);
  } catch {
    return failure('bad-format');
  }
  if (!hasExactKeys(envelope, ['payload', 'sig'])) return failure('bad-format');
  const payloadBytes = decodeBase64(envelope.payload);
  const signature = decodeBase64(envelope.sig);
  if (!payloadBytes || signature?.length !== 64) return failure('bad-format');

  try {
    const key = publicKey instanceof crypto.KeyObject ? publicKey : crypto.createPublicKey(publicKey);
    if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519' ||
        !crypto.verify(null, Buffer.from(envelope.payload, 'ascii'), key, signature)) return failure('bad-signature');
  } catch {
    return failure('bad-signature');
  }

  let payload;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes));
  } catch {
    return failure('bad-format');
  }
  if (!hasExactKeys(payload, ['v', 'employeeId', 'machine', 'issuedAt', 'expiresAt']) ||
      payload.v !== 1 || !isValidEmployeeId(payload.employeeId) || !isValidMachineCode(payload.machine)) {
    return failure('bad-format');
  }
  const firstDay = parseUtcDay(payload.issuedAt);
  const expiryDay = parseUtcDay(payload.expiresAt);
  if (!(firstDay < expiryDay)) return failure('bad-format');
  if (payload.machine !== machineCode) return failure('wrong-machine');
  const timestamp = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(timestamp) || !Number.isFinite(new Date(timestamp).getTime())) return failure('clock-rollback');
  const today = Math.floor(timestamp / DAY_MS);
  if (today < firstDay) return failure('clock-rollback');
  if (today >= expiryDay) return failure('expired');
  return { ok: true, reason: 'ok', employeeId: payload.employeeId, expiresAt: payload.expiresAt, daysLeft: expiryDay - today };
}

module.exports = { getMachineCode, verifyLicense, isValidEmployeeId, isValidMachineCode };
