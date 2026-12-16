// `steps.overran@1` (rogo-admin `stuck`, as a fact about a finished run): an attempt worked longer
// than its window. The time its tickets waited on a person is not the attempt's work and is left
// out; an attempt that never ended has no duration to judge.
//
// `steps.overran@2` (`audit@3`, _plans/settings-registry/step-execution-limits.md 4.1): the same,
// with the window taken from the run instead of a constant — 75 % of the agent-step timeout the
// CR froze when it started (`workflow.agentStep.startToCloseTimeoutMs`), so 90 minutes at the
// 2-hour default. A CR whose snapshot does not hold the key (started before it was declared, or
// before the freeze existed) runs with the code default, and so is judged against it. Read off
// `view.cr` — the record keeps the full `change_requests` row — so the check stays pure
// (rule.rule-checks-are-pure).

import { formatDuration } from '@rogo/api-schemas/primitives';

import { frozenValue } from '../../../../platform/core/domain/settings/frozen.js';
import { AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS } from '../../../../platform/core/domain/settings/workflow.js';
import type { RecordView } from '../../run-analysis/checks/record-view.js';
import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { attemptEvidence, attemptTicketWaitMs, attemptWallMs, childOf } from './reads.js';

// A constant of this version: changing it is `steps.overran@2`.
const WINDOW_MS = 45 * 60_000;

// `@2`'s share of the step timeout an attempt may work before it is called an overrun.
const TIMEOUT_SHARE = 0.75;

// The window a check judges a run by, and the words a finding names it with.
interface OverrunWindow {
  ms: number;
  words: string;
}

// `45`, `1.5`: minutes to one decimal.
function minutesOf(ms: number): string {
  return formatDuration(ms, { style: 'decimalMinutes' });
}

function stepsOverranOver(
  id: string,
  title: string,
  windowOf: (view: RecordView) => OverrunWindow,
): AuditCheck {
  return {
    id,
    title,
    severity: 'advisory',
    run(view) {
      const bound = windowOf(view);
      let finished = 0;
      const findings: FindingDraft[] = [];
      for (const attempt of view.attempts) {
        const wall = attemptWallMs(attempt);
        if (wall === null) continue;
        finished += 1;
        const worked = Math.max(0, wall - attemptTicketWaitMs(attempt, view.asOf));
        if (worked <= bound.ms) continue;
        const minutes = Math.round(worked / 60_000);
        findings.push(
          findingOf('advisory', {
            category: 'step_overran',
            target: 'rogo_harness',
            title: `${attempt.activityType} worked ${String(minutes)} minutes, past its ${bound.words}`,
            step: attempt.activityType,
            key: 'window',
            evidence: [attemptEvidence(attempt, `worked ${String(worked)} ms`)],
          }),
        );
      }
      return resultOf(finished > 0, findings, { windowMs: bound.ms });
    },
  };
}

export const stepsOverran = stepsOverranOver(
  'steps.overran@1',
  'No attempt worked longer than 45 minutes',
  () => ({ ms: WINDOW_MS, words: '45-minute window' }),
);

// The CR's frozen agent-step timeout: the code default with no row, no snapshot, no key, or a
// stored value the declaration no longer accepts (frozenValue).
function frozenStepTimeoutMs(view: RecordView): number {
  return frozenValue(childOf(view.cr, 'settingsSnapshot'), AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS);
}

export const stepsOverranFrozenWindow = stepsOverranOver(
  'steps.overran@2',
  `No attempt worked longer than 75% of its step timeout (${minutesOf(
    AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS.default * TIMEOUT_SHARE,
  )} minutes at the default)`,
  (view) => {
    const timeoutMs = frozenStepTimeoutMs(view);
    // Floored to a whole millisecond: a worked time is whole milliseconds, so the bound is the same.
    const ms = Math.floor(timeoutMs * TIMEOUT_SHARE);
    return {
      ms,
      words: `${minutesOf(ms)}-minute window (75% of the ${minutesOf(timeoutMs)}-minute step timeout)`,
    };
  },
);
