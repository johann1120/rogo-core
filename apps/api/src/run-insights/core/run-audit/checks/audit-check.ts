// An audit check (_plans/cr-retro/run-audit-service.md, "The checks"): a rule check that also
// says what a failure of it means for an audit — `blocking` or `advisory` — and files its
// findings at the matching severity (blocking → major, advisory → minor). Pure, like every rule
// check (rule.rule-checks-are-pure): it reads only its RecordView.

import type { RecordView } from '../../run-analysis/checks/record-view.js';
import type { CheckResult, RuleCheck } from '../../run-analysis/checks/rule-check.js';
import type {
  Evidence,
  FindingDraft,
  FindingSeverity,
  FindingTarget,
} from '../../run-analysis/domain/finding.js';

export type AuditSeverity = 'blocking' | 'advisory';

export interface AuditCheck extends RuleCheck {
  readonly severity: AuditSeverity;
}

// The finding store's column limits.
const STEP_MAX = 120;
const KEY_MAX = 200;

export interface FindingFields {
  category: string;
  target: FindingTarget;
  title: string;
  // The step it is about (an activity type) and what it is within its check and step (a
  // document id, a trigger, a route): both part of the fingerprint.
  step: string;
  key: string;
  evidence: Evidence[];
  suggestion?: string;
}

function findingSeverityOf(severity: AuditSeverity): FindingSeverity {
  return severity === 'blocking' ? 'major' : 'minor';
}

export function findingOf(severity: AuditSeverity, fields: FindingFields): FindingDraft {
  return {
    category: fields.category,
    target: fields.target,
    severity: findingSeverityOf(severity),
    title: fields.title,
    step: fields.step.slice(0, STEP_MAX),
    key: fields.key.slice(0, KEY_MAX),
    evidence: fields.evidence,
    ...(fields.suggestion !== undefined && { suggestion: fields.suggestion }),
  };
}

// A result from the findings a check made: `fail` with any, `pass` with none, or
// `not_applicable` when the record held nothing the check is about.
export function resultOf(
  applicable: boolean,
  findings: FindingDraft[],
  metrics?: Record<string, number>,
): CheckResult {
  let status: CheckResult['status'] = 'pass';
  if (!applicable) status = 'not_applicable';
  else if (findings.length > 0) status = 'fail';
  return { status, findings, ...(metrics !== undefined && { metrics }) };
}

export function deliveryChecks(check: {
  legacy: string;
  current: string;
  title: string;
  severity: AuditSeverity;
  run(view: RecordView, exact: boolean): CheckResult;
}): [AuditCheck, AuditCheck] {
  const version = (id: string, exact: boolean): AuditCheck => ({
    id,
    title: check.title,
    severity: check.severity,
    run: (view) => check.run(view, exact),
  });
  return [version(check.legacy, false), version(check.current, true)];
}
