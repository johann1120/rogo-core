// A finding (_plans/cr-retro/run-analysis-service.md, 5.5): one thing an analysis found, with its
// evidence in the record and a suggestion. Its fingerprint is built from what the record holds —
// the check or kind, the step, the category and the target, and a key naming the thing itself —
// so the same finding in another run is the same fingerprint (operator decision, 2026-10-04: not
// the audit log's `fingerprintOf`).

import { sha256 } from '../../../../shared/core/domain/content-digest.js';

// Where a fix would go.
export const FINDING_TARGETS = [
  'rogo_prompt',
  'rogo_contract',
  'rogo_harness',
  'rogo_code',
  'target_documents',
  'target_code_map',
  'target_code',
] as const;
export type FindingTarget = (typeof FINDING_TARGETS)[number];

export const FINDING_SEVERITIES = ['info', 'minor', 'major', 'critical'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

// Where in the record: a part role, an attempt, a session and a line, a commit and a path.
export interface Evidence {
  role?: string;
  attempt?: string;
  session?: string;
  line?: number;
  commit?: string;
  path?: string;
  note?: string;
}

// What a check or a model analysis reports; the service adds the rest.
export interface FindingDraft {
  category: string;
  target: FindingTarget;
  severity: FindingSeverity;
  title: string;
  suggestion?: string;
  // The step it is about: an activity type or a step key.
  step?: string;
  // What makes this finding this finding within its check and step (a document id, a tool name).
  key?: string;
  evidence: Evidence[];
}

export interface Finding extends FindingDraft {
  id: string;
  analysisId: string;
  recordId: string;
  source: 'rule' | 'model';
  checkOrKind: string;
  fingerprint: string;
  createdAt: Date;
}

// Lower case, runs of anything else to one dash, so wording drift does not split a fingerprint.
function normalise(part: string): string {
  const dashed = part.toLowerCase().replaceAll(/[^a-z0-9._*-]+/g, '-');
  let start = 0;
  let end = dashed.length;
  while (start < end && dashed.charAt(start) === '-') start += 1;
  while (end > start && dashed.charAt(end - 1) === '-') end -= 1;
  return dashed.slice(start, end);
}

// `documents.unanswered@1` and `@2` are the same check: a new version still recognises its
// findings.
function unversioned(id: string): string {
  return id.split('@')[0] ?? id;
}

export function findingFingerprint(checkOrKind: string, draft: FindingDraft): string {
  const parts = [
    unversioned(checkOrKind),
    draft.step ?? '',
    draft.category,
    draft.target,
    draft.key ?? '',
  ].map((part) => normalise(part));
  return sha256(parts.join('/'));
}
