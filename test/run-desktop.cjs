'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { desktopLicense } = require('./fixtures.cjs');
const goldenFrames = 'golden-frames-desktop.cjs';
const smoke = [
  'desktop.cjs',
  'license-desktop.cjs',
  'draft-delete-desktop.cjs',
  'upgrade-backup-desktop.cjs',
  'newer-project-desktop.cjs',
  'cut-shortcuts-desktop.cjs',
  'command-palette-desktop.cjs',
  'timeline-edit-controls-desktop.cjs',
  'narration-trim-desktop.cjs',
  'music-mix-desktop.cjs',
  'seed-batch-desktop.cjs',
  'export-queue-desktop.cjs',
  'software-update-desktop.cjs',
  goldenFrames,
];

async function run() {
  const all = (await fs.readdir(__dirname))
    .filter((name) => name !== path.basename(__filename) && (name === 'desktop.cjs' || name.endsWith('-desktop.cjs')))
    .sort();
  const isSmoke = process.argv.includes('--smoke');
  const scenarioIndex = process.argv.indexOf('--scenario');
  const scenario = process.argv[scenarioIndex + 1];
  if (scenarioIndex >= 0 && !all.includes(scenario)) throw Error('未知桌面测试场景');
  const names = scenarioIndex >= 0 ? [scenario] : isSmoke ? smoke : all;
  const authorization = await desktopLicense();
  const tempDirectory = await fs.realpath(os.tmpdir());
  const parent = path.resolve(process.env.JIAJIAN_TEST_ARTIFACTS || 'run-data/test-artifacts');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'desktop-'));
  const result = [];
  for (const name of names) {
    const log = await fs.open(path.join(root, name + '.log'), 'w');
    const env = {
      ...process.env,
      ...authorization,
      ...(process.platform === 'win32' ? { TEMP: tempDirectory, TMP: tempDirectory } : {}),
      JIAJIAN_DESKTOP_SCENARIO: name,
      JIAJIAN_GOLDEN_SMOKE: isSmoke && name === goldenFrames ? '1' : '0',
      JIAJIAN_TEST_SCREENSHOT: path.join(root, name + '.png'),
    };
    delete env.ELECTRON_RUN_AS_NODE;
    let scenarioTemp;
    let status;
    try {
      if (name === 'license-desktop.cjs') {
        scenarioTemp = await fs.mkdtemp(path.join(tempDirectory, 'jiajian-license-ui-'));
        env.JIAJIAN_LICENSE_TEST_ROOT = scenarioTemp;
      } else if (name === goldenFrames) {
        scenarioTemp = await fs.mkdtemp(path.join(tempDirectory, 'jiajian-golden-'));
        Object.assign(env, {
          JIAJIAN_GOLDEN_ROOT: scenarioTemp,
          TEMP: scenarioTemp,
          TMP: scenarioTemp,
          TMPDIR: scenarioTemp,
        });
      } else if (name === 'narration-trim-desktop.cjs') {
        scenarioTemp = await fs.mkdtemp(path.join(tempDirectory, 'jiajian-trim-'));
        Object.assign(env, {JIAJIAN_NARRATION_TEST_ROOT:scenarioTemp, TEMP:scenarioTemp, TMP:scenarioTemp, TMPDIR:scenarioTemp});
      } else if (name === 'music-mix-desktop.cjs') {
        scenarioTemp = await fs.mkdtemp(path.join(tempDirectory, 'jiajian-mix-'));
        Object.assign(env, {JIAJIAN_MUSIC_TEST_ROOT:scenarioTemp, TEMP:scenarioTemp, TMP:scenarioTemp, TMPDIR:scenarioTemp});
      } else if (name === 'seed-batch-desktop.cjs') {
        scenarioTemp = await fs.mkdtemp(path.join(tempDirectory, 'jiajian-seed-'));
        Object.assign(env, { JIAJIAN_BATCH_SEED_TEST_ROOT: scenarioTemp, TEMP: scenarioTemp, TMP: scenarioTemp, TMPDIR: scenarioTemp });
      } else if (name === 'normalization-desktop.cjs') {
        scenarioTemp = await fs.mkdtemp(path.join(tempDirectory, 'jiajian-normalization-'));
        env.JIAJIAN_NORMALIZATION_TEST_ROOT = scenarioTemp;
      } else if (name === 'newer-project-desktop.cjs') {
        scenarioTemp = await fs.mkdtemp(path.join(tempDirectory, 'jiajian-newer-'));
        env.JIAJIAN_NEWER_TEST_ROOT = scenarioTemp;
      } else if (name === 'upgrade-backup-desktop.cjs') {
        scenarioTemp = await fs.mkdtemp(path.join(tempDirectory, 'jiajian-backup-'));
        env.JIAJIAN_BACKUP_TEST_ROOT = scenarioTemp;
      } else if (name === 'concat-workflow-desktop.cjs') {
        scenarioTemp = await fs.mkdtemp(path.join(tempDirectory, 'jiajian-concat-workflow-'));
        env.JIAJIAN_WORKFLOW_TEST_ROOT = scenarioTemp;
      } else if (name === 'timeline-edit-controls-desktop.cjs' || name === 'timeline-filmstrip-zoom-desktop.cjs') {
        scenarioTemp = await fs.mkdtemp(path.join(tempDirectory, 'jiajian-timeline-edits-'));
        env.JIAJIAN_TIMELINE_TEST_ROOT = scenarioTemp;
      } else if (name === 'interaction-frames-desktop.cjs') {
        scenarioTemp = await fs.mkdtemp(path.join(tempDirectory, 'jiajian-bench-'));
        env.JIAJIAN_FRAME_BENCH_ROOT = scenarioTemp;
      }
      status = await new Promise((resolve) => {
        const child = spawn(require('electron'), [path.join(__dirname, 'desktop-scenario.cjs')], {
          env,
          stdio: ['ignore', log.fd, log.fd],
          windowsHide: true,
        });
        child.once('error', () => resolve(1));
        child.once('close', (code) => resolve(code ?? 1));
      });
    } finally {
      await log.close();
      if (scenarioTemp) await fs.rm(scenarioTemp, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    }
    // Some nested Electron windows close before their rejection handler sets the exit code.
    // Their parent can still exit successfully after the child printed a failed assertion.
    if (status === 0) {
      const logPath = path.join(root, name + '.log');
      const output = await fs.readFile(logPath, 'utf8');
      if (/^(?:Error:|[A-Za-z]+Error(?:\s*\[|:)|UnhandledPromiseRejection|Uncaught (?:Error|Exception))|^基准超时，检查可见窗口/m.test(output)) status = 1;
      if (name === 'caption-layout-desktop.cjs' && !/^caption-layout: all assertions passed\r?$/m.test(output)) {
        await fs.appendFile(logPath, '\n字幕排版专项缺少最终业务断言的完成标记。\n');
        status = 1;
      }
    }
    result.push({ name, status });
    console.log(status ? '失败' : '通过', name);
  }
  console.table(result);
  console.log('日志与失败截图', root);
  process.exitCode = result.some((row) => row.status) ? 1 : 0;
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
