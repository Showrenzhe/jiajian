'use strict';

// Load the real capability probe with only zscale removed from the reported
// build. All subsequent encoding, decoding and desktop IPC use the real tools.
const childProcess = require('node:child_process');
const { promisify } = require('node:util');

function loadWithoutZscale() {
  const original = childProcess.execFile;
  function exec(...args) { return original(...args); }
  exec[promisify.custom] = async (file, args, options) => {
    const result = await promisify(original)(file, args, options);
    if (args.includes('-filters')) {
      result.stdout = result.stdout.split(/\r?\n/).filter(line => !/\bzscale\s+V->V/.test(line)).join('\n');
    }
    return result;
  };
  childProcess.execFile = exec;
  try {
    require('../src/media-color.cjs');
  } finally {
    childProcess.execFile = original;
  }
}

module.exports = { loadWithoutZscale };
