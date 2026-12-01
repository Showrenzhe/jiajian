"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { generateKeyPairSync, sign } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { verifyLicense } = require("../src/license.cjs");

const repo = path.resolve(__dirname, "..");
const machine = "0123-4567-89AB-CDEF-0123";
const record = { v: 1, employeeId: "TEST101", machine, issuedAt: "2028-02-28", expiresAt: "2028-03-01" };
const keys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey.export({ type: "spki", format: "pem" });
const marker = ["BEGIN", "PRIVATE", "KEY"].join(" ");

function envelope(data = record) {
  const payload = Buffer.from(JSON.stringify(data)).toString("base64");
  const sig = sign(null, Buffer.from(payload, "ascii"), keys.privateKey).toString("base64");
  return { payload, sig };
}

function verify(text, now = "2028-02-28T00:00:00Z", machineCode = machine) {
  return verifyLicense(text, { publicKey, machineCode, now: new Date(now) });
}

test("validity starts at UTC midnight and excludes the UTC expiry date", () => {
  const text = JSON.stringify(envelope());
  assert.deepEqual(verify(text), {
    ok: true, reason: "ok", employeeId: record.employeeId, expiresAt: record.expiresAt, daysLeft: 2,
  });
  assert.equal(verify(text, "2028-02-27T23:59:59.999Z").reason, "clock-rollback");
  assert.equal(verify(text, "2028-02-29T23:59:59.999Z").daysLeft, 1);
  assert.equal(verify(text, "2028-03-01T00:00:00Z").reason, "expired");
});

test("a modified payload and a license issued for another machine are rejected", () => {
  const original = envelope();
  const modified = envelope({ ...record, employeeId: "TEST100" });
  assert.equal(verify(JSON.stringify({ ...original, payload: modified.payload })).reason, "bad-signature");
  assert.equal(verify(JSON.stringify(original), undefined, "FFFF-4567-89AB-CDEF-0123").reason, "wrong-machine");
});

test("malformed envelopes and signed invalid calendar dates are rejected", () => {
  for (const text of ["{", "{}", JSON.stringify({ ...envelope(), payload: "!" }),
    JSON.stringify(envelope({ ...record, issuedAt: "2028-02-30" }))]) {
    assert.equal(verify(text).reason, "bad-format");
  }
});

test("the license text limit includes the full UTF-8 envelope", () => {
  const atLimit = JSON.stringify(envelope()).padEnd(16 * 1024, " ");
  assert.equal(verify(atLimit).reason, "ok");
  assert.equal(verify(atLimit + " ").reason, "bad-format");
});

test("git-tracked files contain no private key marker", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: repo, encoding: "utf8" })
    .split("\0").filter(Boolean);
  assert.ok(files.length > 0, "Git must enumerate tracked files");
  for (const name of files) {
    assert.ok(!fs.readFileSync(path.join(repo, name)).includes(marker), `Private key marker in ${name}`);
  }
});

test("issuer creates keys, refuses key replacement and records each interactive issue", (t) => {
  const relativeTemp = path.relative(repo, os.tmpdir());
  assert.ok(path.isAbsolute(relativeTemp) || relativeTemp === ".." || relativeTemp.startsWith(".." + path.sep),
    "issuer tests require a temp directory outside the repository");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "jiajian-license-test-"));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const directory = path.join(profile, "Documents", "佳剪发证");
  const read = (name) => fs.readFileSync(path.join(directory, name), "utf8");
  function run(command, input = "") {
    const result = spawnSync(process.execPath, [path.join(repo, "tools", "license-issuer", "issue.cjs"), command], {
      cwd: profile, env: { ...process.env, USERPROFILE: profile, HOME: profile },
      input, encoding: "utf8", timeout: 10_000, windowsHide: true,
    });
    assert.ifError(result.error);
    assert.ok(result.status !== null, "issuer terminated unexpectedly");
    const output = result.stdout + result.stderr;
    assert.ok(!output.includes(marker), "issuer printed a private key");
    return { status: result.status, output };
  }

  const generated = run("keygen");
  assert.equal(generated.status, 0);
  const pub = read("public.pem");
  const originalKey = read("private.pem");
  assert.ok(!pub.includes(marker), "public key file contains private material");
  assert.ok(generated.output.includes(pub.trim()), "keygen must print the public key");
  assert.notEqual(run("keygen").status, 0);
  assert.ok(read("private.pem") === originalKey && read("public.pem") === pub, "existing keys changed");

  const issuedDir = path.join(directory, "已发证");
  const input = [record.employeeId, "invalid", machine, "", ""].join("\n");
  const before = new Date().toISOString().slice(0, 10);
  assert.equal(run("issue", input).status, 0);
  const [name] = fs.readdirSync(issuedDir);
  const text = fs.readFileSync(path.join(issuedDir, name), "utf8");
  const issued = JSON.parse(Buffer.from(JSON.parse(text).payload, "base64").toString("utf8"));
  const after = new Date().toISOString().slice(0, 10);
  assert.ok(issued.issuedAt === before || issued.issuedAt === after, "unexpected UTC issue date");
  const verified = verifyLicense(text, { publicKey: pub, machineCode: machine, now: new Date(issued.issuedAt) });
  assert.equal(verified.ok, true);
  assert.equal(verified.daysLeft, 90);
  assert.equal(verified.employeeId, record.employeeId);
  assert.equal(name, `${record.employeeId}_${issued.expiresAt}.jjlicense`);
  const otherMachine = "FFFF-4567-89AB-CDEF-0123";
  assert.equal(run("issue", input.replace(machine, otherMachine)).status, 0);
  const files = fs.readdirSync(issuedDir);
  assert.equal(files.length, 2);
  assert.ok(fs.readFileSync(path.join(issuedDir, name), "utf8") === text, "issuer replaced an existing license");
  const secondText = fs.readFileSync(path.join(issuedDir, files.find((file) => file !== name)), "utf8");
  const second = JSON.parse(Buffer.from(JSON.parse(secondText).payload, "base64").toString("utf8"));
  const secondResult = verifyLicense(secondText, { publicKey: pub, machineCode: otherMachine, now: new Date(second.issuedAt) });
  assert.equal(secondResult.ok, true);
  const csv = read("发证记录.csv");
  assert.ok(!csv.includes(marker), "CSV contains private material");
  const lines = csv.trim().split(/\r?\n/);
  assert.equal(lines.length, 3);
  assert.equal(lines[0], "工号,机器码,签发日,到期日");
  assert.equal(lines[1], [record.employeeId, machine, issued.issuedAt, issued.expiresAt].join(","));
  assert.equal(lines[2], [record.employeeId, otherMachine, second.issuedAt, second.expiresAt].join(","));
});
