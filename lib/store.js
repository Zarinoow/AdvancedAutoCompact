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

/** Merge `patch` into the stored session and return the result. */
function updateSession(paths, sessionId, patch) {
  const current = readSession(paths, sessionId) || { sessionId };
  const merged = { ...current, ...patch, sessionId };
  writeJsonAtomic(sessionFile(paths, sessionId), merged);
  return merged;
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
  appendLog,
};
