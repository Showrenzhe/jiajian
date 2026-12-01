'use strict';

const assert = require('node:assert/strict');
const { generateKeyPairSync, sign } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createLicenseStore, createExpiryTimer } = require('../src/license-store.cjs');

const machine = 'ABCD-1234-ABCD-1234-ABCD';
const issued = Date.UTC(2030, 2, 2);
const day = 86_400_000;

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jiajian-activation-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const runData = path.join(dir, 'run-data');
  await fs.mkdir(runData);
  const keys = generateKeyPairSync('ed25519');
  const env = { JIAJIAN_TEST_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }) };
  let current = issued;
  const options = { env, userData: dir, runData, isPackaged: false, machine: async () => machine, now: () => current };
  async function issue(name, employeeId, bind = machine, expiresAt = '2030-04-10') {
    const payload = Buffer.from(JSON.stringify({ v: 1, employeeId, machine: bind, issuedAt: '2030-03-01', expiresAt })).toString('base64');
    const file = path.join(dir, name);
    await fs.writeFile(file, JSON.stringify({ payload, sig: sign(null, Buffer.from(payload), keys.privateKey).toString('base64') }));
    return file;
  }
  return { dir, options, issue, installed: path.join(dir, 'license.jjlicense'), setTime: value => { current = value; } };
}

test('packaged activation ignores both development license variables', async t => {
  const f = await fixture(t);
  const file = await f.issue('test.jjlicense', 'EMP');
  f.options.env.JIAJIAN_TEST_LICENSE = await fs.readFile(file, 'utf8');
  assert.equal((await createLicenseStore(f.options).check()).ok, true);
  const production = createLicenseStore({ ...f.options, isPackaged: true });
  assert.equal((await production.check()).reason, 'missing');
  assert.equal((await production.importFile(file)).reason, 'bad-signature');
  await assert.rejects(fs.stat(f.installed), { code: 'ENOENT' });
});

test('import survives restart, invalid renewals preserve current license, simultaneous checks see a complete file', async t => {
  const f = await fixture(t);
  const initial = await f.issue('first.jjlicense', 'EMP-01');
  const next = await f.issue('renew.jjlicense', 'EMP-02');
  const wrong = await f.issue('wrong.jjlicense', 'EMP-03', 'FFFF-1234-ABCD-1234-ABCD');
  const store = createLicenseStore(f.options);
  assert.equal((await store.importFile(initial)).ok, true);
  assert.equal((await store.importFile(wrong)).reason, 'wrong-machine');
  assert.equal((await store.check()).employeeId, 'EMP-01');
  const [renewed, reread] = await Promise.all([store.importFile(next), store.check()]);
  assert.equal(renewed.employeeId, 'EMP-02');
  assert.equal(reread.employeeId, 'EMP-02');
  assert.equal(await fs.readFile(f.installed, 'utf8'), await fs.readFile(next, 'utf8'));
  f.setTime(Date.UTC(2030, 3, 10));
  assert.equal((await createLicenseStore(f.options).check()).reason, 'expired');
});

test('the clock high-water mark survives restart and accepts at most 24 hours of rollback', async t => {
  const f = await fixture(t);
  const file = await f.issue('test.jjlicense', 'EMP');
  f.setTime(issued + 3 * day);
  assert.equal((await createLicenseStore(f.options).importFile(file)).ok, true);
  f.setTime(issued + 2 * day);
  assert.equal((await createLicenseStore(f.options).check()).ok, true);
  f.setTime(issued + 2 * day - 1);
  assert.equal((await createLicenseStore(f.options).check()).reason, 'clock-rollback');
  assert.equal((await createLicenseStore(f.options).importFile(file)).reason, 'clock-rollback');
  f.setTime(issued + 3 * day);
  assert.equal((await createLicenseStore(f.options).check()).ok, true);
  await fs.writeFile(path.join(f.options.runData, 'license-clock.json'), '{');
  assert.equal((await createLicenseStore(f.options).check()).reason, 'storage-error');
});

test('expiry timers rearm long periods and renewal replaces the previous deadline', () => {
  let now = issued;
  const timers = new Map();
  let count = 0;
  const handle = createExpiryTimer(() => { count++; }, {
    now: () => now, set: (fn, delay) => { const key = {}; timers.set(key, { fn, delay }); return key; }, clear: id => timers.delete(id),
  });
  handle.schedule('2030-04-10');
  assert.equal([...timers.values()][0].delay, 2_147_483_647);
  now = Date.UTC(2030, 3, 9);
  handle.schedule('2030-04-10');
  assert.equal([...timers.values()][0].delay, day);
  handle.schedule('2030-04-11');
  assert.equal(timers.size, 1);
  now += day;
  assert.equal(handle.due(), false);
  now += day;
  assert.equal(handle.due(), true);
  [...timers.values()][0].fn();
  assert.equal(count, 1);
  handle.cancel();
  assert.equal(timers.size, 0);
});