#!/usr/bin/env node
'use strict';

// Back end of the `/aac` command: shows and changes the config.
//   aac.js                      the current settings
//   aac.js on | off             turn the plugin on or off
//   aac.js <setting> [value]    show or change one setting (`context 300` = 300k tokens)
//   aac.js reset [setting|all]  back to the default
//   aac.js json                 settings and choices for the menu, as JSON
//   aac.js set <setting> <value> [<setting> <value>...]   quiet change, answers JSON (menu)

const { getPaths } = require('../lib/paths');
const { loadConfig } = require('../lib/config');
const settings = require('../lib/settings');

const IDLE_COMPACT_FLOOR = 200_000;

function help() {
  const rows = settings.SETTINGS.map((s) => `  ${s.name.padEnd(14)} ${s.label}${s.aliases.length ? ` (also: ${s.aliases.join(', ')})` : ''}`);
  return [
    'Usage: /aac [on | off | <setting> [value] | reset [setting|all] | help]',
    '  /aac                opens the settings menu',
    '  /aac context        opens a slider for the minimum context',
    '  /aac context 300    sets it to 300k tokens (300000 works too)',
    '',
    'Settings:',
    ...rows,
  ].join('\n');
}

function show(config) {
  const lines = [`Advanced Auto Compact settings (${getPaths(process.env).configFile}):`];
  for (const setting of settings.SETTINGS) {
    lines.push(`  ${setting.label.padEnd(22)} ${settings.formatValue(setting, settings.getPath(config, setting.path))}   (/aac ${setting.name})`);
  }
  return lines.join('\n');
}

function changed(setting, config) {
  const value = settings.getPath(config, setting.path);
  if (setting.name === 'enabled') return `Advanced Auto Compact ${value ? 'enabled' : 'disabled'}.`;
  const lines = [`${setting.label} set to ${settings.formatValue(setting, value)}.`];
  if (setting.kind === 'tokens' && value !== 0) lines[0] = `${setting.label} set to ${settings.formatValue(setting, value)} (${value.toLocaleString('en-US')}).`;
  if (setting.name === 'context' && value < IDLE_COMPACT_FLOOR) {
    lines.push(`Note: outside supported terminals, also set CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS=${value} so idle compaction can run below 200k.`);
  }
  return lines.join('\n');
}

/** Run one `/aac` invocation; returns `{ output, isError }`. */
function runAac(argv, paths) {
  const [first, ...rest] = argv;
  const command = (first || '').toLowerCase();

  if (!command || command === 'show' || command === 'status' || command === 'list') {
    return { output: show(loadConfig(paths)) };
  }
  if (command === 'help' || command === '--help' || command === '-h') return { output: help() };
  if (command === 'json') {
    return { output: JSON.stringify({ configFile: paths.configFile, settings: settings.describeSettings(loadConfig(paths)) }) };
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
    const setting = settings.findSetting(name);
    if (!setting) return { output: `Unknown setting "${rest[0]}". Try /aac help.`, isError: true };
    return { output: changed(setting, settings.resetValues(paths, setting)) };
  }

  const setting = settings.findSetting(command);
  if (!setting) return { output: `Unknown setting "${first}". Try /aac help.`, isError: true };
  if (rest.length === 0) {
    const value = settings.getPath(loadConfig(paths), setting.path);
    return { output: `${setting.label}: ${settings.formatValue(setting, value)}` };
  }
  const parsed = settings.parseValue(setting, rest.join(' '));
  if (parsed.error) return { output: `${setting.label}: ${parsed.error}.`, isError: true };
  return { output: changed(setting, settings.applyValues(paths, [{ setting, value: parsed.value }])) };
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
