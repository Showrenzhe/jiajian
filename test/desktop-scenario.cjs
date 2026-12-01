'use strict';
const scenario = process.env.JIAJIAN_DESKTOP_SCENARIO;
// The activation page displays the host machine code. Keep it out of CI screenshots.
if (scenario !== 'license-desktop.cjs') require('./desktop-failure-hook.cjs');
require(require('node:path').join(__dirname, scenario));
