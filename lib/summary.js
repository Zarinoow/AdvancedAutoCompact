'use strict';

/**
 * Extra instructions appended to the compaction prompt, only for compactions
 * the plugin triggered. They add to the usual summary, they do not replace it.
 */
const SUMMARY_INSTRUCTIONS = [
  'This compaction was triggered because the account usage limit is almost reached:',
  'the work is paused and will resume after the limit resets, from this summary only.',
  'In addition to the usual summary, state precisely: the task in progress and the exact step it stopped at,',
  'the remaining steps, the files created or modified, any subagent or background task that was interrupted,',
  'and every instruction or constraint from the user that must still apply.',
].join(' ');

module.exports = { SUMMARY_INSTRUCTIONS };
