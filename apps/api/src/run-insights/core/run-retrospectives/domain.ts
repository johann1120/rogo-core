// What the Run Retrospective Service keeps (_plans/cr-retro/run-retrospective-service.md,
// "Storage"; the tables live in `run_insights` since 13): the request and the link to its
// analysis, the follow-ups in order, bots' proposals, people's decisions and the work items they
// filed or linked, and the change feed bots read. Nothing is copied from an analysis: a
// retrospective's state, synopsis, failure and cost are its analysis's.

import type { ProposalProposer, ProposalProposerIdentity } from '@rogo/api-schemas';

import {
  FINDING_SEVERITIES,
  type FindingSeverity,
  type FindingTarget,
} from '../run-analysis/domain/finding.js';
import type { RetrospectiveTrigger } from './types/type.js';

export type RetrospectiveState = 'queued' | 'running' | 'finished' | 'failed';

// Who asked for a retrospective or a follow-up: a person (their sub), a System (its id) or this
// service itself (an automatic one).
export interface Requester {
  kind: 'person' | 'system' | 'service';
  id: string;
}

export interface Retrospective {
  id: string;
  changeRequestId: string;
  customerId: string | null;
  repositoryId: string | null;
  recordId: string;
  typeId: string;
  trigger: RetrospectiveTrigger;
  requestedBy: Requester;
  // A person's note on a run by hand, added to the question (R11).
  note: string | null;
  // It reads a snapshot of an unfinished CR, not its final record.
  onSnapshot: boolean;
  // The analysis that ran the type's rule checks first, and the model analysis it asked.
  checksAnalysisId: string | null;
  analysisId: string | null;
  // Only when it never reached an analysis.
  failure: string | null;
  announcedAt: Date | null;
  createdAt: Date;
}

export type NewRetrospective = Omit<
  Retrospective,
  'checksAnalysisId' | 'analysisId' | 'failure' | 'announcedAt' | 'createdAt'
>;

export interface FollowUp {
  retrospectiveId: string;
  seq: number;
  analysisId: string;
  // The conversation a person's question was told in; null for a bot's.
  conversationId: string | null;
  askedBy: Requester;
  announcedAt: Date | null;
  createdAt: Date;
}

export type NewFollowUp = Omit<FollowUp, 'seq' | 'announcedAt' | 'createdAt'>;

// What a bot proposes a person file for a finding.
export interface ProposalDraft {
  title?: string;
  description?: string;
  cost?: string;
  proposedFix?: string;
  functionalArea?: string;
}

export interface Proposal {
  id: string;
  findingId: string;
  retrospectiveId: string;
  customerId: string | null;
  proposer: ProposalProposerIdentity;
  rationale: string;
  draft: ProposalDraft;
  createdAt: Date;
}

export type NewProposal = Omit<Proposal, 'createdAt'>;

// A proposal on a page or a tool response, with the System's current name.
export type FindingProposalView = Omit<Proposal, 'proposer'> & { proposer: ProposalProposer };

// `fixed`: a person says it was fixed, and where (`fixedIn`); the one decision after an accept.
export type DecisionKind = 'accepted' | 'not_now' | 'fixed';

// A fingerprint's history is kept per customer, and per repository for a `target_*` finding.
export interface FingerprintScope {
  customerId: string | null;
  // null for a `rogo_*` finding: Rogo's own, whatever repository the run was in.
  repositoryId: string | null;
  fingerprint: string;
}

export interface Decision extends FingerprintScope {
  id: string;
  findingId: string;
  retrospectiveId: string;
  decision: DecisionKind;
  decidedBy: string;
  note: string | null;
  // A `fixed` decision's commit SHA or CR ref; null for any other.
  fixedIn: string | null;
  // An accept whose filing failed: why (failures-always-visible 1.4). Null
  // otherwise, and once its work item is linked.
  filingError: string | null;
  createdAt: Date;
}

export type NewDecision = Omit<Decision, 'createdAt' | 'filingError' | 'fixedIn'> & {
  fixedIn?: string | null;
};

export interface DecisionWorkItem {
  decisionId: string;
  workItemId: string;
  // Its display number (`TD-12`).
  workItemRef: string;
  // True: this accept filed it; false: an item already accepted for the fingerprint was linked.
  filed: boolean;
  createdAt: Date;
}

export type ChangeKind = 'finished' | 'answered' | 'proposed' | 'decided';

// One row of the bots' feed, in `seq` order.
export interface Change {
  seq: number;
  customerId: string | null;
  retrospectiveId: string;
  findingId: string | null;
  change: ChangeKind;
  createdAt: Date;
}

export type NewChange = Omit<Change, 'seq' | 'createdAt'>;

// A fingerprint's history in its scope: the distinct CRs it was found in (snapshots and repeated
// analyses of one CR count once), when, the latest decision and the accepted work item.
export interface FingerprintHistory extends FingerprintScope {
  crCount: number;
  firstSeen: Date;
  lastSeen: Date;
  latestDecision: DecisionKind | null;
  latestDecisionAt: Date | null;
  acceptedWorkItemId: string | null;
  acceptedWorkItemRef: string | null;
  // The scope's latest `fixed` decision: where, and when it was marked.
  fixedIn: string | null;
  fixedAt: Date | null;
}

// A retrospective's finding with what was proposed and decided on it (`v_findings`).
export interface FindingRow {
  findingId: string;
  retrospectiveId: string;
  fingerprint: string;
  scope: FingerprintScope;
  category: string;
  target: FindingTarget;
  severity: FindingSeverity;
  step: string | null;
  key: string | null;
  title: string;
  suggestion: string | null;
  evidence: unknown[];
  // This finding's own latest decision, and the work item its accept filed or linked.
  decision: DecisionKind | null;
  decidedAt: Date | null;
  decidedBy: string | null;
  decisionNote: string | null;
  // Its latest decision's `fixedIn`, when that decision is `fixed`.
  fixedIn: string | null;
  // It has an accept, whatever its latest decision (an accept stays after a `fixed`), and when.
  accepted: boolean;
  acceptedAt: Date | null;
  acceptedDecisionId: string | null;
  workItemId: string | null;
  workItemRef: string | null;
  workItemFiled: boolean | null;
  // The accept's filing error, while it has no work item.
  filingError: string | null;
  proposals: number;
  // The fingerprint's history in its scope.
  seenInCrs: number;
  scopeDecision: DecisionKind | null;
  scopeDecisionAt: Date | null;
  scopeWorkItemId: string | null;
  scopeWorkItemRef: string | null;
  // The scope's latest `fixed` decision. Whether this finding's run started after it is the
  // service's to say (`raisedAfterFix`): the run's start is the Run Analysis Service's.
  scopeFixedIn: string | null;
  scopeFixedAt: Date | null;
  createdAt: Date;
}

// A finding raised in a run that started after its scope was decided `fixed`: the fix did not
// hold. Measured from the run's first attempt, never from when the finding was written — a run on
// the build before the fix, looked back on after the fix was marked, does not count.
export function raisedAfterFix(firstAttemptAt: Date | null, fixedAt: Date | null): boolean {
  return (
    firstAttemptAt !== null && fixedAt !== null && firstAttemptAt.getTime() > fixedAt.getTime()
  );
}

// The scope a finding's history is kept in.
export function scopeOf(
  target: FindingTarget,
  customerId: string | null,
  repositoryId: string | null,
  fingerprint: string,
): FingerprintScope {
  return {
    customerId,
    repositoryId: target.startsWith('target_') ? repositoryId : null,
    fingerprint,
  };
}

// ── every finding across retrospectives (_plans/retro-findings-tool.md, 4.2) ──

// `rogo` is every `rogo_*` target, `target` every `target_*`, or one target.
export type FindingsTarget = 'rogo' | 'target' | FindingTarget;

// Where a page of findings stopped: the last row's time, in microseconds since the epoch (what
// Postgres stamps), and its id. Newest first, so the next page is everything before it.
export interface FindingsCursor {
  createdUs: number;
  findingId: string;
}

// Which retrospectives `retrospectiveCount` counts.
export interface RetrospectiveCountInput {
  typeIds: readonly string[];
  // Exclusive.
  since: Date;
  customerId?: string;
  repositoryId?: string;
}

export interface FindingsAcrossFilter {
  since: Date;
  // Exclusive; none: up to now, whatever was written in the read's own millisecond included.
  until?: Date;
  // One customer's; every customer's when absent.
  customerId?: string;
  target?: FindingsTarget;
  // The severities kept (`severityAtLeast`); every one when absent.
  severities?: readonly FindingSeverity[];
  // No decision on the finding, and its scope decided nothing, or `fixed` (whether the fix held
  // is the service's to say: the run's start is the Run Analysis Service's).
  open: boolean;
  limit: number;
  after?: FindingsCursor;
}

// A finding with its retrospective: what the cross-run read lists.
export interface AcrossFindingRow extends FindingRow {
  typeId: string;
  changeRequestId: string;
  recordId: string;
  // The retrospective's own customer and repository (the scope's repository is null for `rogo_*`).
  customerId: string | null;
  repositoryId: string | null;
  cursor: FindingsCursor;
}

// The severities at or above one.
export function severitiesFrom(least: FindingSeverity): FindingSeverity[] {
  return FINDING_SEVERITIES.slice(FINDING_SEVERITIES.indexOf(least));
}

// Whether a target is what a `FindingsTarget` names.
export function targetMatches(target: FindingTarget, filter: FindingsTarget): boolean {
  if (filter === 'rogo') return target.startsWith('rogo_');
  if (filter === 'target') return target.startsWith('target_');
  return target === filter;
}

// A cursor as a tool hands it out and takes it back: `<microseconds>.<finding id>`.
export function cursorText(cursor: FindingsCursor): string {
  return `${String(cursor.createdUs)}.${cursor.findingId}`;
}

const CURSOR = /^(\d{1,17})\.([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})$/;

export function cursorOf(text: string): FindingsCursor | null {
  const match = CURSOR.exec(text);
  if (match === null) return null;
  return { createdUs: Number(match[1]), findingId: match[2] ?? '' };
}
