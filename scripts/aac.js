#!/usr/bin/env node
'use strict';

// Back end of the `/aac` command: shows and changes the config, and runs the plugin's tools.
//   aac.js [show]                   the current settings
//   aac.js on | off                 turn the plugin on or off
//   aac.js <setting> [value]        show or change one setting (`context 300` = 300k tokens)
//   aac.js <group> [values]         show or change a group (`work 8h-23h mon-fri`, `limits 95 98`)
//   aac.js reset [setting|group|all]
//   aac.js status | log [lines] | setup | uninstall
//   aac.js json                     settings, groups and choices for the menu, as JSON
//   aac.js set <setting> <value> [<setting> <value>...]   quiet change, answers JSON (menu)

const fs = require('node:fs');
const path = require('node:path');
const { getPaths } = require('../lib/paths');
const { loadConfig } = require('../lib/config');
const settings = require('../lib/settings');

const IDLE_COMPACT_FLOOR = 200_000;
const DEFAULT_LOG_LINES = 20;
const MAX_LOG_LINES = 500;

const GROUP_USAGE = {
  work: '/aac work 8h-23h mon-fri   (or 9:00-18:00, weekdays, always)',
  limits: '/aac limits 95 98         (5-hour, then weekly threshold)',
  resume: '/aac resume on 5          (on/off and/or the delay in minutes)',
};

function help() {
  const lines = [
    'Usage:',
    '  /aac                       open the settings menu',
    '  /aac on | off              turn the plugin on or off',
    '  /aac <group>               open the menu on one group (work, limits, resume...)',
    '  /aac <setting>             pick a value on a slider (e.g. /aac context)',
    '  /aac <setting> <value>     change one setting (e.g. /aac context 300 = 300k tokens)',
    ...Object.values(GROUP_USAGE).map((usage) => `  ${usage}`),
    '  /aac show                  list every setting',
    '  /aac reset [name|all]      back to the default',
    '  /aac status                usage reading and decision per session',
    '  /aac log [lines]           last lines of the decision log',
    '  /aac setup | uninstall     install or remove the status line recorder',
  ];
  for (const group of settings.GROUPS) {
    lines.push('', `${group.label} (/aac ${group.name}):`);
    for (const s of settings.settingsOf(group)) {
      lines.push(`  ${s.name.padEnd(14)} ${s.label}${s.aliases.length ? ` (also: ${s.aliases.join(', ')})` : ''}`);
    }
  }
  return lines.join('\n');
}

function show(config, paths) {
  const lines = [`Advanced Auto Compact settings (${paths.configFile}):`];
  for (const group of settings.GROUPS) {
    lines.push(`${group.label}:`);
    for (const s of settings.settingsOf(group)) {
      lines.push(`  ${s.label.padEnd(22)} ${settings.formatValue(s, settings.getPath(config, s.path))}`);
    }
  }
  lines.push('Change one with /aac <setting> <value>, or open the menu with /aac.');
  return lines.join('\n');
}

function changed(setting, config, note) {
  const value = settings.getPath(config, setting.path);
  if (setting.name === 'enabled') return `Advanced Auto Compact ${value ? 'enabled' : 'disabled'}.`;
  const shown = settings.formatValue(setting, value);
  const exact = setting.kind === 'tokens' ? ` (${value.toLocaleString('en-US')})` : '';
  const lines = [`${setting.label} set to ${shown}${exact}${note ? `, ${note}` : ''}.`];
  if (setting.name === 'context' && value < IDLE_COMPACT_FLOOR) {
    lines.push(`Note: outside supported terminals, also set CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS=${value} so idle compaction can run below 200k.`);
  }
  return lines.join('\n');
}

function readLog(paths, count) {
  try {
    const lines = fs.readFileSync(paths.logFile, 'utf8').trimEnd().split('\n');
    return lines.slice(-count).join('\n') || 'The log is empty.';
  } catch {
    return 'The log is empty.';
  }
}

function runTool(name, paths) {
  if (name === 'status') {
    const { buildStatus } = require('./status');
    return { output: buildStatus({ ...process.env, AAC_HOME: paths.home }) };
  }
  const { runSetup, defaultSettingsFile } = require('./setup');
  const { messages } = runSetup({
    settingsFile: defaultSettingsFile(),
    paths,
    pluginRoot: path.resolve(__dirname, '..'),
    uninstall: name === 'uninstall',
  });
  return { output: messages.join('\n') };
}

/** Run one `/aac` invocation; returns `{ output, isError }`. */
function runAac(argv, paths) {
  const [first, ...rest] = argv;
  const command = (first || '').toLowerCase();

  if (!command || command === 'show' || command === 'list' || command === 'settings') {
    return { output: show(loadConfig(paths), paths) };
  }
  if (command === 'help' || command === '--help' || command === '-h') return { output: help() };
  if (command === 'status' || command === 'setup' || command === 'uninstall') return runTool(command, paths);
  if (command === 'log' || command === 'logs') {
    const count = Number.parseInt(rest[0], 10);
    return { output: readLog(paths, Number.isFinite(count) && count > 0 ? Math.min(count, MAX_LOG_LINES) : DEFAULT_LOG_LINES) };
  }
  if (command === 'json') {
    const config = loadConfig(paths);
    return {
      output: JSON.stringify({
        configFile: paths.configFile,
        groups: settings.describeGroups(),
        settings: settings.describeSettings(config),
      }),
    };
  }
  if (command === 'on' || command === 'off') {
    const setting = settings.findSetting('enabled');
    return { output: changed(setting, settings.applyValues(paths, [{ setting, value: command === 'on' }])) };
  }
  if (command === 'set') {
    const entries = [];
    const errors = [];
    for (let i = 0; i + 1 < rest.length; i += 2) {
      const setting = settings.findSetting(rest[i]);
      const parsed = setting ? settings.parseValue(setting, rest[i + 1]) : { error: `unknown setting "${rest[i]}"` };
      if (parsed.error) errors.push(`${rest[i]}: ${parsed.error}`);
      else entries.push({ setting, value: parsed.value });
    }
    if (entries.length) settings.applyValues(paths, entries);
    return { output: JSON.stringify({ isSaved: entries.length > 0, errors }) };
  }
  if (command === 'reset') {
    const name = (rest[0] || '').toLowerCase();
    if (!name || name === 'all') {
      settings.resetValues(paths, null);
      return { output: 'Every setting is back to its default.' };
    }
    const group = settings.findGroup(name);
    if (group) {
      let config;
      for (const setting of settings.settingsOf(group)) config = settings.resetValues(paths, setting);
      return { output: `${group.label} back to the default: ${settings.formatGroup(group, config)}.` };
    }
    const setting = settings.findSetting(name);
    if (!setting) return { output: `Unknown setting "${rest[0]}". Try /aac help.`, isError: true };
    return { output: changed(setting, settings.resetValues(paths, setting)) };
  }

  const group = settings.findGroup(command);
  if (group) {
    if (rest.length === 0) return { output: `${group.label}: ${settings.formatGroup(group, loadConfig(paths))}` };
    const parsed = settings.parseGroup(group, rest);
    if (parsed.error) {
      const usage = GROUP_USAGE[group.name];
      return { output: `${group.label}: ${parsed.error}.${usage ? `\nUsage: ${usage}` : ''}`, isError: true };
    }
    const config = settings.applyValues(paths, parsed.entries);
    return { output: `${group.label} set to ${settings.formatGroup(group, config)}.` };
  }

  const setting = settings.findSetting(command);
  if (!setting) return { output: `Unknown command or setting "${first}". Try /aac help.`, isError: true };
  if (rest.length === 0) {
    const value = settings.getPath(loadConfig(paths), setting.path);
    return { output: `${setting.label}: ${settings.formatValue(setting, value)}` };
  }
  const parsed = settings.parseValue(setting, rest.join(' '));
  if (parsed.error) return { output: `${setting.label}: ${parsed.error}.`, isError: true };
  return { output: changed(setting, settings.applyValues(paths, [{ setting, value: parsed.value }]), parsed.note) };
}

if (require.main === module) {
  try {
    const { output, isError } = runAac(process.argv.slice(2), getPaths(process.env));
    (isError ? console.error : console.log)(output);
    process.exitCode = isError ? 1 : 0;
  } catch (error) {
    console.error(String(error.message || error));
    process.exitCode = 1;
  }
}

module.exports = { runAac };
