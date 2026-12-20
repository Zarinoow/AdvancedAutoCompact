'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runSetup } = require('../scripts/setup');
const { makeTempPaths } = require('./helpers');

const PLUGIN_ROOT = path.join(__dirname, '..');

function prepare(settings) {
  const paths = makeTempPaths();
  const settingsFile = path.join(paths.home, 'claude', 'settings.json');
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  if (settings !== undefined) fs.writeFileSync(settingsFile, typeof settings === 'string' ? settings : JSON.stringify(settings));
  const readSettings = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const readConfig = () => JSON.parse(fs.readFileSync(paths.configFile, 'utf8'));
  return { paths, settingsFile, readSettings, readConfig };
}

test('chains an existing status line and restores it on uninstall', () => {
  const original = { type: 'command', command: 'my-line.sh', padding: 1 };
  const { paths, settingsFile, readSettings, readConfig } = prepare({ theme: 'dark', statusLine: original });

  runSetup({ settingsFile, paths, pluginRoot: PLUGIN_ROOT });
  const installed = readSettings();
  assert.equal(installed.theme, 'dark');
  assert.ok(installed.statusLine.command.includes(paths.shimFile));
  assert.equal(installed.statusLine.padding, 1);
  assert.equal(readConfig().chainStatusLine, 'my-line.sh');
  assert.ok(fs.existsSync(paths.shimFile));
  assert.equal(fs.readFileSync(paths.pluginRootFile, 'utf8'), PLUGIN_ROOT);
  assert.ok(fs.existsSync(`${settingsFile}.aac-backup`));

  runSetup({ settingsFile, paths, pluginRoot: PLUGIN_ROOT, uninstall: true });
  assert.deepEqual(readSettings().statusLine, original);
  assert.equal(readConfig().chainStatusLine, null);
  assert.ok(!fs.existsSync(paths.shimFile));
});

test('running setup twice keeps the original chain', () => {
  const { paths, settingsFile, readConfig } = prepare({ statusLine: { type: 'command', command: 'my-line.sh' } });
  runSetup({ settingsFile, paths, pluginRoot: PLUGIN_ROOT });
  runSetup({ settingsFile, paths, pluginRoot: PLUGIN_ROOT });
  assert.equal(readConfig().chainStatusLine, 'my-line.sh');
});

test('keeps an existing config file', () => {
  const { paths, settingsFile, readConfig } = prepare({});
  fs.mkdirSync(paths.home, { recursive: true });
  fs.writeFileSync(paths.configFile, JSON.stringify({ fiveHourThreshold: 97 }));
  runSetup({ settingsFile, paths, pluginRoot: PLUGIN_ROOT });
  assert.equal(readConfig().fiveHourThreshold, 97);
});

test('works without a settings file and removes the status line on uninstall', () => {
  const { paths, settingsFile, readSettings } = prepare(undefined);
  runSetup({ settingsFile, paths, pluginRoot: PLUGIN_ROOT });
  assert.ok(readSettings().statusLine.command.includes(paths.shimFile));
  runSetup({ settingsFile, paths, pluginRoot: PLUGIN_ROOT, uninstall: true });
  assert.equal(readSettings().statusLine, undefined);
});

test('refuses to touch an unreadable settings file', () => {
  const { paths, settingsFile } = prepare('{ broken');
  assert.throws(() => runSetup({ settingsFile, paths, pluginRoot: PLUGIN_ROOT }), /settings/);
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), '{ broken');
});

test('the shim runs the recorder of the recorded plugin root', () => {
  const { paths, settingsFile } = prepare({});
  runSetup({ settingsFile, paths, pluginRoot: PLUGIN_ROOT });
  const { spawnSync } = require('node:child_process');
  const run = spawnSync(process.execPath, [paths.shimFile], {
    input: JSON.stringify({ session_id: 's', context_window: { total_input_tokens: 5000 } }),
    env: { ...process.env, AAC_HOME: paths.home },
  });
  assert.equal(run.stdout.toString(), 'AAC · ctx 5k');
});
