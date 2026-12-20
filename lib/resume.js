'use strict';

/** Build a one-shot cron expression ("M H D Mo *") for an epoch time, in local time. */
function cronForEpoch(epochSeconds) {
  const date = new Date(epochSeconds * 1000);
  return `${date.getMinutes()} ${date.getHours()} ${date.getDate()} ${date.getMonth() + 1} *`;
}

const ENDINGS = {
  pause: 'Do not call any other tool after it: the session is being paused and will be compacted. Then end your turn with one short sentence saying the work is paused until the limit resets.',
  continue: 'Then continue your current work normally.',
  end: 'Then end your turn with one short sentence saying the work will resume when the limit resets.',
};

/**
 * Text given to the model so that it schedules its own resume prompt.
 * Hooks cannot create cron jobs; only the model can call CronCreate.
 * `mode`: 'pause' (session is frozen next), 'continue' (keep working), 'end' (turn is over).
 */
function buildResumeInstruction({ cron, prompt, mode }) {
  const header = '[Advanced Auto Compact] The account usage limit is almost reached. Auto-resume is enabled:';
  const call = `call the CronCreate tool exactly once with cron "${cron}", recurring false, and prompt ${JSON.stringify(prompt)}.`;
  return `${header} ${call} ${ENDINGS[mode] || ENDINGS.continue}`;
}

module.exports = { cronForEpoch, buildResumeInstruction };
