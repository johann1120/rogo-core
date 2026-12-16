// Improvement suggestions (_plans/tech-debt-from-retros/top-improvements-tool.md, 3.1,
// arch.improvement-suggestions): one run's request, the candidate set it gave the model, and the
// analysis that answers it. The row keeps no state, answer or cost: those are the analysis's.

import type { FindingSeverity } from '../run-analysis/domain/finding.js';
import type { FindingsTarget } from '../run-retrospectives/domain.js';

export const IMPROVEMENT_SUGGESTIONS_KIND = 'improvement_suggestions@1';

// What a run was asked for.
export interface SuggestionParams {
  n: number;
  // ISO times: the window of retrospectives read.
  since: string;
  until: string | null;
  target?: FindingsTarget;
}

// One CR a candidate's findings were raised in.
export interface CandidateCr {
  id: string;
  number: number | null;
}

// What past runs said of a candidate (4.4): read from their analyses' answers, never copied.
export interface CandidateHistory {
  // How many past runs put it in their top.
  timesSuggested: number;
  lastSuggestedAt: string | null;
  // The last time a past run left it out, why and what it named.
  lastExcluded: { at: string; reason: ExclusionReason; ref: string } | null;
}

// A group of open findings the model weighs: one problem, recurring.
export interface Candidate {
  // `rogo:<target>:<key>` across customers; `target:<customer>:<repository>:<target>:<key>` per
  // customer and repository; a finding with no key groups by its fingerprint.
  groupKey: string;
  target: string;
  // The latest finding's.
  title: string;
  maxSeverity: FindingSeverity;
  // Finding ids, newest first.
  findings: string[];
  // Record ids, latest first.
  records: string[];
  crs: CandidateCr[];
  customers: string[];
  // For a `target_*` candidate: its customer and repository; null for a `rogo_*` one.
  customerId: string | null;
  repositoryId: string | null;
  // Findings in the group.
  occurrences: number;
  // The largest of its findings' `seenInCrs` (one fingerprint's distinct CRs in its scope), shown
  // beside `occurrences` (the group across retrospective types).
  seenInCrs: number;
  firstSeen: string;
  lastSeen: string;
  // The Rogo builds the latest finding's run ran on, oldest first.
  lastRogoShas: string[];
  // A `target_*` candidate's target-repository head at its latest finding; null for `rogo_*`.
  lastTargetSha: string | null;
  // The paths its findings' evidence names, at most 20.
  paths: string[];
  // Retrospectives of the same types run in its scope since it was last seen.
  runsSinceLastSeen: number;
  raisedAfterFix: boolean;
  history: CandidateHistory;
}

// The set a run gave the model: the top of the ranking, and how many more were only counted.
export interface CandidateSet {
  given: Candidate[];
  counted: number;
}

export interface ImprovementSuggestion {
  id: string;
  // Who asked, as `askerId` spells it.
  askedBy: string;
  // The pinned customer; null for a run across every customer.
  customerId: string | null;
  params: SuggestionParams;
  candidates: CandidateSet;
  // Null only when there were no candidates (answered empty, no model run).
  analysisId: string | null;
  createdAt: Date;
}

export type NewImprovementSuggestion = Omit<ImprovementSuggestion, 'createdAt'>;

export const EXCLUSION_REASONS = [
  'covered_by_work_item',
  'covered_by_cr',
  'stopped_after_commit',
] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

// The lease key of a scope: one start at a time per pinned customer, or across every customer.
export function scopeKeyOf(customerId: string | null): string {
  return customerId === null ? 'all' : `customer:${customerId}`;
}
