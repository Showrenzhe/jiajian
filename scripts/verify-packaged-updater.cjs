'use strict';

const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');

// Load from the shipped archive with its own Electron runtime. Build-time
// dependencies in the checkout must not mask a missing runtime dependency.
const fromPackage = createRequire(path.join(process.resourcesPath, 'app.asar', 'package.json'));
const { version } = fromPackage('./package.json');
const { NsisUpdater } = fromPackage('electron-updater');
const { createAppUpdates } = fromPackage('./src/app-updates.cjs');
const updater = new NsisUpdater(null, { version });
const service = createAppUpdates({ app: { isPackaged: true, getVersion: () => version }, updater });
assert.equal(service.getState().status, 'idle', '成品中的 Windows 更新组件未能初始化');
