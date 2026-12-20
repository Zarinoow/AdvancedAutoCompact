#!/usr/bin/env node
'use strict';

// Advanced Auto Compact status line shim.
// Stable path referenced by settings.json; it loads the recorder of the installed plugin
// version, whose path the plugin writes to `plugin-root` at every session start.

const fs = require('node:fs');
const path = require('node:path');

try {
  const root = fs.readFileSync(path.join(__dirname, 'plugin-root'), 'utf8').trim();
  require(path.join(root, 'scripts', 'statusline.js')).run().finally(() => process.exit(0));
} catch {
  process.exit(0);
}
