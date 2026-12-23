'use strict';

const path = require('node:path');

const SCRIPTS_DIR = path.join(__dirname, '..', 'scripts', 'terminals');

/** Supported terminals, in detection order: multiplexers first, since they own the input. */
const TERMINAL_KINDS = ['tmux', 'wezterm', 'kitty', 'konsole', 'iterm2', 'apple-terminal', 'windows-console'];

/**
 * Each detector returns a descriptor when its terminal hosts Claude Code, else null.
 * `forced` is true when the user chose this terminal explicitly in the config.
 */
const DETECTORS = {
  tmux: (env) => (env.TMUX_PANE ? { kind: 'tmux', target: env.TMUX_PANE } : null),
  wezterm: (env) => (env.WEZTERM_PANE ? { kind: 'wezterm', target: env.WEZTERM_PANE } : null),
  // A detached process has no terminal, so kitty needs its socket unless the user forces it.
  kitty: (env, platform, claude, forced) => (env.KITTY_WINDOW_ID && (env.KITTY_LISTEN_ON || forced)
    ? { kind: 'kitty', target: env.KITTY_WINDOW_ID, socket: env.KITTY_LISTEN_ON || null }
    : null),
  konsole: (env) => (env.KONSOLE_DBUS_SERVICE && env.KONSOLE_DBUS_SESSION
    ? { kind: 'konsole', service: env.KONSOLE_DBUS_SERVICE, session: env.KONSOLE_DBUS_SESSION }
    : null),
  iterm2: (env) => (env.ITERM_SESSION_ID ? { kind: 'iterm2', target: env.ITERM_SESSION_ID.split(':').pop() } : null),
  'apple-terminal': (env, platform, claude) => (env.TERM_PROGRAM === 'Apple_Terminal' && claude && claude.tty
    ? { kind: 'apple-terminal', tty: `/dev/${claude.tty}` }
    : null),
  'windows-console': (env, platform, claude) => (platform === 'win32' && claude
    ? { kind: 'windows-console', pid: claude.pid }
    : null),
};

/** Find how to type into the terminal that runs Claude Code. */
function detectTerminal(env, config, platform, claude) {
  const mode = config.injector;
  if (mode === 'none' || mode === 'plugin') return { kind: 'none' };
  if (DETECTORS[mode]) return DETECTORS[mode](env, platform, claude, true) || { kind: 'none' };
  for (const kind of TERMINAL_KINDS) {
    const terminal = DETECTORS[kind](env, platform, claude, false);
    if (terminal) return terminal;
  }
  return { kind: 'none' };
}

/** Commands that type `text` then press Enter, run without a shell. */
function buildTypeCommands(terminal, text) {
  switch (terminal.kind) {
    case 'tmux':
      return [
        { cmd: 'tmux', args: ['send-keys', '-t', terminal.target, '-l', text] },
        { cmd: 'tmux', args: ['send-keys', '-t', terminal.target, 'Enter'] },
      ];
    case 'wezterm': {
      const base = ['cli', 'send-text', '--pane-id', terminal.target, '--no-paste'];
      return [{ cmd: 'wezterm', args: [...base, text] }, { cmd: 'wezterm', args: [...base, '\r'] }];
    }
    case 'kitty': {
      const base = ['@', ...(terminal.socket ? ['--to', terminal.socket] : []), 'send-text', '--match', `id:${terminal.target}`];
      // kitty processes escape sequences in send-text, so "\r" is a carriage return.
      return [{ cmd: 'kitty', args: [...base, text] }, { cmd: 'kitty', args: [...base, '\\r'] }];
    }
    case 'konsole': {
      const base = ['--session', '--type=method_call', `--dest=${terminal.service}`, terminal.session, 'org.kde.konsole.Session.sendText'];
      return [{ cmd: 'dbus-send', args: [...base, `string:${text}`] }, { cmd: 'dbus-send', args: [...base, 'string:\r'] }];
    }
    case 'iterm2':
      // `write text` presses Enter by itself.
      return [{ cmd: 'osascript', args: [path.join(SCRIPTS_DIR, 'iterm2-type.applescript'), terminal.target, text] }];
    case 'apple-terminal':
      return [{ cmd: 'osascript', args: [path.join(SCRIPTS_DIR, 'terminal-app-type.applescript'), terminal.tty, text] }];
    case 'windows-console':
      return [{
        cmd: 'powershell.exe',
        args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS_DIR, 'windows-type.ps1'), '-TargetPid', String(terminal.pid), '-Text', text],
      }];
    default:
      return [];
  }
}

module.exports = { TERMINAL_KINDS, detectTerminal, buildTypeCommands };
