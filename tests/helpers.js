'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getPaths } = require('../lib/paths');

/** Create an isolated data root and return its paths. */
function makeTempPaths() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aac-test-'));
  return getPaths({ AAC_HOME: home });
}

module.exports = { makeTempPaths };
