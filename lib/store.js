'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** Read a JSON file, returning `fallback` when it is missing or unreadable. */
function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** Write JSON through a temporary file and a rename, so readers never see half a file. */
function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function sessionFile(paths, sessionId) {
  const safeId = String(sessionId).replace(/[^A-Za-z0-9_-]/g, '_');
  return path.join(paths.sessionsDir, `${safeId}.json`);
}

function readLimits(paths) {
  return readJson(paths.limitsFile, null);
}

function writeLimits(paths, limits) {
  writeJsonAtomic(paths.limitsFile, limits);
}

function readSession(paths, sessionId) {
  return readJson(sessionFile(paths, sessionId), null);
}

const LOCK_STALE_MS = 2000;
const LOCK_RETRY_MS = 5;

function tryLock(lock) {
  try {
    fs.mkdirSync(lock);
    return true;
  } catch {
    return false;
  }
}

function dropStaleLock(lock) {
  try {
    if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmdirSync(lock);
  } catch {
    // Released in the meantime.
  }
}

// Parallel hooks and the status line all rewrite the same session file.
function withLock(file, run) {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const giveUpAt = Date.now() + 2 * LOCK_STALE_MS;
  let isLocked = tryLock(lock);
  while (!isLocked && Date.now() < giveUpAt) {
    dropStaleLock(lock);
    isLocked = tryLock(lock);
    if (!isLocked) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_RETRY_MS);
  }
  try {
    return run();
  } finally {
    if (isLocked) fs.rmSync(lock, { recursive: true, force: true });
  }
}

/** Merge `patch` (or what it returns for the current session) into the stored session and return the result. */
function updateSession(paths, sessionId, patch) {
  const file = sessionFile(paths, sessionId);
  return withLock(file, () => {
    const current = readSession(paths, sessionId) || { sessionId };
    const merged = { ...current, ...(typeof patch === 'function' ? patch(current) : patch), sessionId };
    writeJsonAtomic(file, merged);
    return merged;
  });
}

function listSessions(paths) {
  let names;
  try {
    names = fs.readdirSync(paths.sessionsDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith('.json'))
    .map((name) => readJson(path.join(paths.sessionsDir, name), null))
    .filter(Boolean);
}

/** Delete session files not observed for `maxAgeSeconds`, so hooks do not read them forever. */
function pruneSessions(paths, now, maxAgeSeconds) {
  for (const session of listSessions(paths)) {
    const lastSeen = Math.max(session.observedAt || 0, session.frozenAt || 0, session.lastUserPromptAt || 0);
    if (now - lastSeen > maxAgeSeconds) fs.rmSync(sessionFile(paths, session.sessionId), { force: true });
  }
}

/** Append one JSON line to the decision log. Logging never throws. */
function appendLog(paths, entry) {
  try {
    fs.mkdirSync(path.dirname(paths.logFile), { recursive: true });
    fs.appendFileSync(paths.logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  } catch {
    // Logging is best effort.
  }
}

module.exports = {
  readJson,
  writeJsonAtomic,
  readLimits,
  writeLimits,
  readSession,
  updateSession,
  listSessions,
  pruneSessions,
  appendLog,
};
