'use strict';

const os = require('node:os');
const path = require('node:path');

/**
 * Resolve every file location used by the plugin.
 * The data root is `$AAC_HOME`, or `~/.claude/advanced-auto-compact` by default.
 */
function getPaths(env = process.env) {
  const home = env.AAC_HOME || path.join(os.homedir(), '.claude', 'advanced-auto-compact');
  const stateDir = path.join(home, 'state');
  return {
    home,
    configFile: path.join(home, 'config.json'),
    stateDir,
    sessionsDir: path.join(stateDir, 'sessions'),
    limitsFile: path.join(stateDir, 'limits.json'),
    logFile: path.join(home, 'aac.log'),
    shimFile: path.join(home, 'statusline.js'),
    pluginRootFile: path.join(home, 'plugin-root'),
  };
}

module.exports = { getPaths };
