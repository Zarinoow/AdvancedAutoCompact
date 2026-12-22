#!/usr/bin/env node
'use strict';

// Wire the status line recorder into Claude Code settings (plugins cannot ship a status line),
// keep the user's previous status line as a chained command, and write a default config.
// `--uninstall` restores the previous status line.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getPaths } = require('../lib/paths');
const { DEFAULT_CONFIG } = require('../lib/config');
const { readJson, writeJsonAtomic } = require('../lib/store');

const REFRESH_INTERVAL_SECONDS = 30;

function defaultSettingsFile(env = process.env) {
  const dir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(dir, 'settings.json');
}

function readSettings(settingsFile) {
  if (!fs.existsSync(settingsFile)) return {};
  try {
    return JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  } catch {
    throw new Error(`Cannot parse ${settingsFile}: fix the settings file first, nothing was changed.`);
  }
}

function previousFile(paths) {
  return path.join(paths.home, 'previous-statusline.json');
}

function isOurs(statusLine, paths) {
  return Boolean(statusLine && typeof statusLine.command === 'string' && statusLine.command.includes(paths.shimFile));
}

function updateConfig(paths, patch) {
  const current = readJson(paths.configFile, null);
  const base = current && typeof current === 'object' ? current : { ...DEFAULT_CONFIG, workHours: { ...DEFAULT_CONFIG.workHours } };
  writeJsonAtomic(paths.configFile, { ...base, ...patch });
}

function install({ settingsFile, paths, pluginRoot }) {
  const messages = [];
  const settings = readSettings(settingsFile);

  if (fs.existsSync(settingsFile) && !fs.existsSync(`${settingsFile}.aac-backup`)) {
    fs.copyFileSync(settingsFile, `${settingsFile}.aac-backup`);
    messages.push(`Backup of your settings: ${settingsFile}.aac-backup`);
  }

  fs.mkdirSync(paths.home, { recursive: true });
  fs.copyFileSync(path.join(pluginRoot, 'templates', 'statusline-shim.js'), paths.shimFile);
  fs.writeFileSync(paths.pluginRootFile, pluginRoot);

  const current = settings.statusLine;
  if (!isOurs(current, paths)) {
    writeJsonAtomic(previousFile(paths), { statusLine: current === undefined ? null : current });
    const chain = current && current.type === 'command' && current.command ? current.command : null;
    updateConfig(paths, { chainStatusLine: chain });
    messages.push(chain ? `Your status line is kept and chained: ${chain}` : 'No previous status line: a compact AAC line is shown.');
  } else {
    updateConfig(paths, {});
    messages.push('Status line already set up.');
  }

  const padding = current && Number.isFinite(current.padding) ? { padding: current.padding } : {};
  settings.statusLine = {
    type: 'command',
    command: `node "${paths.shimFile}"`,
    refreshInterval: REFRESH_INTERVAL_SECONDS,
    ...padding,
  };
  writeJsonAtomic(settingsFile, settings);
  messages.push(`Status line recorder installed in ${settingsFile}.`);
  messages.push(`Config: ${paths.configFile} (change it with /aac)`);
  messages.push('Restart your Claude Code sessions so they pick up the new status line.');
  return { messages };
}

function uninstall({ settingsFile, paths }) {
  const settings = readSettings(settingsFile);
  const previous = readJson(previousFile(paths), null);
  if (isOurs(settings.statusLine, paths)) {
    if (previous && previous.statusLine) settings.statusLine = previous.statusLine;
    else delete settings.statusLine;
    writeJsonAtomic(settingsFile, settings);
  }
  if (fs.existsSync(paths.configFile)) updateConfig(paths, { chainStatusLine: null });
  for (const file of [paths.shimFile, previousFile(paths)]) fs.rmSync(file, { force: true });
  return { messages: ['Previous status line restored. You can now uninstall the plugin.'] };
}

/** Install (or, with `uninstall`, remove) the status line recorder. */
function runSetup({ settingsFile, paths, pluginRoot, uninstall: remove = false }) {
  return remove ? uninstall({ settingsFile, paths }) : install({ settingsFile, paths, pluginRoot });
}

if (require.main === module) {
  try {
    const { messages } = runSetup({
      settingsFile: defaultSettingsFile(),
      paths: getPaths(process.env),
      pluginRoot: path.resolve(__dirname, '..'),
      uninstall: process.argv.includes('--uninstall'),
    });
    console.log(messages.join('\n'));
  } catch (error) {
    console.error(String(error.message || error));
    process.exit(1);
  }
}

module.exports = { runSetup, defaultSettingsFile };
