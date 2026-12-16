// `steps.failed@1`: an attempt failed, or a step ran again — resumed after a failure, retried by
// Temporal on the same record, or redone at someone's request. Findings name the trigger and
// the error. A send-back (the next review round) is how review works, not a finding.

import type { AttemptView } from '../../run-analysis/checks/record-view.js';
import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { attemptEvidence, numberOf, type Row, tailOf, textOf, triggerOf } from './reads.js';

const RERUNS = new Set(['resume', 'redo']);

function failureOf(attempt: AttemptView): FindingDraft | null {
  if (attempt.status !== 'failed') return null;
  const error = tailOf(': ', attempt.errorMessage);
  return findingOf('advisory', {
    category: 'step_failed',
    target: 'rogo_code',
    title: `${attempt.activityType} failed${error}`,
    step: attempt.activityType,
    key: 'failed',
    evidence: [attemptEvidence(attempt, 'status failed')],
  });
}

function rerunOf(attempt: AttemptView): FindingDraft | null {
  const trigger = triggerOf(attempt);
  if (trigger !== null && RERUNS.has(trigger)) {
    const after = tailOf(' after: ', textOf(attempt.trigger, 'previousError'));
    return findingOf('advisory', {
      category: 'step_rerun',
      target: 'rogo_code',
      title: `${attempt.activityType} ran again (${trigger})${after}`,
      step: attempt.activityType,
      key: trigger,
      evidence: [attemptEvidence(attempt, `trigger ${trigger}`)],
    });
  }
  if (attempt.attemptNumber > 1) {
    return findingOf('advisory', {
      category: 'step_retried',
      target: 'rogo_code',
      title: `${attempt.activityType} was retried on the same record (attempt ${String(attempt.attemptNumber)})`,
      step: attempt.activityType,
      key: 'retry',
      evidence: [attemptEvidence(attempt, `attempt ${String(attempt.attemptNumber)}`)],
    });
  }
  return null;
}

function redoOf(redo: Row): FindingDraft {
  const label = textOf(redo, 'label') ?? textOf(redo, 'stepKey') ?? 'a step';
  const by = textOf(redo, 'requestedBy') ?? 'someone';
  const number = numberOf(redo, 'number');
  const outcome = tailOf(', ', textOf(redo, 'outcome'));
  return findingOf('advisory', {
    category: 'redo_requested',
    target: 'rogo_code',
    title: `${by} asked for "${label}" to be redone${outcome}`,
    step: label,
    key: 'redo',
    evidence: [{ role: 'redos', note: `redo ${number === null ? '?' : String(number)}` }],
  });
}

export const stepsFailed: AuditCheck = {
  id: 'steps.failed@1',
  title: 'No step failed, and none had to run again',
  severity: 'advisory',
  run(view) {
    const findings: FindingDraft[] = [];
    for (const attempt of view.attempts) {
      for (const finding of [failureOf(attempt), rerunOf(attempt)]) {
        if (finding !== null) findings.push(finding);
      }
    }
    for (const redo of view.redos) findings.push(redoOf(redo));
    return resultOf(view.attempts.length > 0 || view.redos.length > 0, findings);
  },
};
