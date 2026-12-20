'use strict';

const childProcess = require('node:child_process');

/**
 * Find a way to type into the terminal that runs Claude Code.
 * Hooks cannot run slash commands, so `/compact` is typed like a user would.
 */
function detectInjector(env, config) {
  const mode = config.injector;
  if (mode === 'none') return { kind: 'none' };

  const kittyWindow = env.KITTY_WINDOW_ID;
  const kittySocket = env.KITTY_LISTEN_ON || null;
  if (mode === 'kitty') return kittyWindow ? { kind: 'kitty', target: kittyWindow, socket: kittySocket } : { kind: 'none' };
  if (mode === 'tmux') return env.TMUX_PANE ? { kind: 'tmux', target: env.TMUX_PANE } : { kind: 'none' };

  // auto: kitty needs a remote control socket, because a detached process has no terminal.
  if (kittyWindow && kittySocket) return { kind: 'kitty', target: kittyWindow, socket: kittySocket };
  if (env.TMUX_PANE) return { kind: 'tmux', target: env.TMUX_PANE };
  return { kind: 'none' };
}

/** Commands that type `text` then press Enter. Sent separately: a single paste is not always submitted. */
function buildInjectCommands(injector, text) {
  if (injector.kind === 'kitty') {
    const base = ['@', ...(injector.socket ? ['--to', injector.socket] : []), 'send-text', '--match', `id:${injector.target}`];
    // kitty processes escape sequences in send-text, so "\r" is a carriage return.
    return [
      { cmd: 'kitty', args: [...base, text] },
      { cmd: 'kitty', args: [...base, '\\r'] },
    ];
  }
  if (injector.kind === 'tmux') {
    return [
      { cmd: 'tmux', args: ['send-keys', '-t', injector.target, '-l', text] },
      { cmd: 'tmux', args: ['send-keys', '-t', injector.target, 'Enter'] },
    ];
  }
  return [];
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

/** Type `text` after `delaySeconds` from a detached process, so the hook can return first. */
function scheduleInjection(injector, text, delaySeconds, spawnFn = childProcess.spawn) {
  const commands = buildInjectCommands(injector, text);
  if (commands.length === 0) return false;
  const lines = commands.map(({ cmd, args }) => [cmd, ...args].map(shellQuote).join(' '));
  const script = `sleep ${Number(delaySeconds) || 0}; ${lines.join('; sleep 0.3; ')}`;
  const child = spawnFn('sh', ['-c', script], { detached: true, stdio: 'ignore' });
  if (child && typeof child.unref === 'function') child.unref();
  return true;
}

module.exports = { detectInjector, buildInjectCommands, scheduleInjection, shellQuote };
