'use strict';

/** Build a one-shot cron expression ("M H D Mo *") for an epoch time, in local time. */
function cronForEpoch(epochSeconds) {
  const date = new Date(epochSeconds * 1000);
  return `${date.getMinutes()} ${date.getHours()} ${date.getDate()} ${date.getMonth() + 1} *`;
}

/**
 * Text added to the model context so that it schedules its own resume prompt.
 * Hooks cannot create cron jobs; only the model can call CronCreate.
 */
function buildResumeInstruction({ cron, prompt, stopAfter }) {
  const call = `call the CronCreate tool exactly once with cron "${cron}", recurring false, and prompt ${JSON.stringify(prompt)}.`;
  const header = '[Advanced Auto Compact] The account usage limit is almost reached. Auto-resume is enabled:';
  if (stopAfter) {
    return `${header} ${call} Do not call any other tool after it: the session is being paused and will be compacted. Then end your turn with one short sentence saying the work is paused until the limit resets.`;
  }
  return `${header} ${call} Then continue your current work normally.`;
}

module.exports = { cronForEpoch, buildResumeInstruction };
