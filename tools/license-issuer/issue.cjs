'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const tty = require('node:tty');
const { isValidEmployeeId, isValidMachineCode } = require('../../src/license.cjs');
const { licenseIssuer: msg } = require('../../src/ui/messages-zh-cn.js');

const directory = path.join(process.env.USERPROFILE || os.homedir(), 'Documents', msg.folder);
const privateFile = path.join(directory, 'private.pem');
const publicFile = path.join(directory, 'public.pem');

function writeNew(file, data) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    fs.unlinkSync(file);
    throw error;
  }
}

async function withFolderLock(action) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = path.join(directory, '.issuer-lock');
  for (let attempt = 0; ; attempt++) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (attempt === 40) throw new Error(msg.busy(lock));
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  try {
    return action();
  } finally {
    fs.rmdirSync(lock);
  }
}

function keygen() {
  if (fs.existsSync(privateFile) || fs.existsSync(publicFile)) throw new Error(msg.keysExist(directory));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519', {
    privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
    publicKeyEncoding: { format: 'pem', type: 'spki' },
  });
  writeNew(privateFile, privateKey);
  try {
    writeNew(publicFile, publicKey);
  } catch (error) {
    fs.unlinkSync(privateFile);
    throw error;
  }
  console.log(msg.backup(directory), '\n' + msg.publicKey + '\n' + publicKey);
}

function readKeyPair() {
  let privatePem, publicPem;
  try {
    privatePem = fs.readFileSync(privateFile);
    publicPem = fs.readFileSync(publicFile);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(msg.keysMissing);
    throw error;
  }
  try {
    const key = crypto.createPrivateKey(privatePem);
    if (key.asymmetricKeyType === 'ed25519' && crypto.createPublicKey(key).equals(crypto.createPublicKey(publicPem))) return key;
  } catch {
    // Key parse errors vary by Node/OpenSSL version.
  }
  throw new Error(msg.keysInvalid);
}

function expiry(issuedAt, value) {
  const days = value === '' ? 90 : Number(value);
  if ((value && !/^\d+$/.test(value)) || !Number.isSafeInteger(days) || days < 1) return '';
  const end = new Date(Date.parse(issuedAt) + days * 86400000);
  if (!(end.getUTCFullYear() <= 9999)) return '';
  return end.toISOString().slice(0, 10);
}

async function readInputs(useConsole) {
  // Readline needs a writable console handle to change and restore the terminal mode.
  const source = useConsole ? new tty.ReadStream(fs.openSync('\\\\.\\CONIN$', 'r+')) : process.stdin;
  const input = readline.createInterface({ input: source, output: process.stdout, crlfDelay: Infinity });
  const lines = input[Symbol.asyncIterator]();
  async function ask(prompt, invalid, parse) {
    for (;;) {
      process.stdout.write(prompt);
      const line = await lines.next();
      if (line.done) throw new Error(msg.cancelled);
      const result = parse(line.value.trim());
      if (result) return result;
      console.log(invalid);
    }
  }
  try {
    const employeeId = await ask(msg.employeePrompt, msg.employeeInvalid, value => isValidEmployeeId(value) && value);
    const machine = await ask(msg.machinePrompt, msg.machineInvalid, value => isValidMachineCode(value.toUpperCase()) && value.toUpperCase());
    const issuedAt = new Date().toISOString().slice(0, 10);
    const expiresAt = await ask(msg.daysPrompt, msg.daysInvalid, value => expiry(issuedAt, value));
    return { v: 1, employeeId, machine, issuedAt, expiresAt };
  } finally {
    input.close();
    if (useConsole) source.destroy();
  }
}

function saveCertificate(data, privateKey) {
  const payload = Buffer.from(JSON.stringify(data), 'utf8').toString('base64');
  const sig = crypto.sign(null, Buffer.from(payload, 'ascii'), privateKey).toString('base64');
  const certificate = JSON.stringify({ payload, sig }) + '\n';
  const issued = path.join(directory, msg.issuedFolder);
  fs.mkdirSync(issued, { recursive: true });
  const log = path.join(directory, msg.logFile);
  let history = '';
  try {
    history = fs.readFileSync(log, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!history) history = '\uFEFF' + msg.logHeader;
  if (!history.endsWith('\n')) history += '\r\n';
  // Employee IDs, machine codes and ISO dates are validated; none contain CSV separators.
  const row = [data.employeeId, data.machine, data.issuedAt, data.expiresAt].join(',') + '\r\n';
  const nextLog = path.join(directory, '.issuer-lock', 'next.csv');
  writeNew(nextLog, history + row);
  let file;
  try {
    for (let index = 1; ; index++) {
      const suffix = index === 1 ? '' : ` (${index})`;
      file = path.join(issued, `${data.employeeId}_${data.expiresAt}${suffix}.jjlicense`);
      try {
        writeNew(file, certificate);
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    try {
      fs.renameSync(nextLog, log);
    } catch (error) {
      fs.unlinkSync(file);
      throw error;
    }
  } finally {
    fs.rmSync(nextLog, { force: true });
  }
  return file;
}

async function main() {
  const command = process.argv[2];
  if (command === 'keygen') return withFolderLock(keygen);
  if (command !== 'issue') throw new Error(msg.usage);
  const key = readKeyPair();
  const data = await readInputs(process.argv[3] === '--console-input');
  const file = await withFolderLock(() => saveCertificate(data, key));
  console.log('\n' + msg.issued(file));
}

main().catch(error => {
  console.error(error.code ? msg.storage(error.message) : error.message);
  process.exitCode = 1;
});
