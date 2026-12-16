// The Run Retrospective Service's store (_plans/cr-retro/run-retrospective-service.md, 4.1, 4.2):
// schema `run_insights`, held to one contract by its fake and its Prisma adapter
// (test/port-contracts/RunRetrospectiveStore.contract.ts). Retrospectives keep only the link to
// their analysis; decisions are append-only, the latest deciding; every finished, answered,
// proposed and decided is a row of the bots' feed.

import type {
  AcrossFindingRow,
  Change,
  Decision,
  DecisionWorkItem,
  FindingRow,
  FindingsAcrossFilter,
  FingerprintHistory,
  FingerprintScope,
  FollowUp,
  NewChange,
  NewDecision,
  NewFollowUp,
  NewProposal,
  NewRetrospective,
  Proposal,
  Retrospective,
  RetrospectiveCountInput,
} from '../domain.js';

export interface RunRetrospectiveStore {
  // ── settings ──
  // Set by the migration to the moment it ran: no automatic retrospective for a record sealed
  // before it.
  retrospectivesSince(): Promise<Date>;
  // One reconciler pass at a time across processes; a lease that expires frees itself.
  takeLease(holder: string, ttlMs: number): Promise<boolean>;
  releaseLease(holder: string): Promise<void>;

  // ── retrospectives ──
  // Null when an automatic retrospective of this record and type already exists.
  create(retrospective: NewRetrospective): Promise<Retrospective | null>;
  get(id: string): Promise<Retrospective | null>;
  // The retrospective whose model analysis this is; null for any other analysis.
  byAnalysis(analysisId: string): Promise<Retrospective | null>;
  // Oldest first.
  ofChangeRequest(changeRequestId: string): Promise<Retrospective[]>;
  // Links its analyses once; false when it already has one or failed.
  link(
    id: string,
    analyses: { checksAnalysisId: string | null; analysisId: string },
  ): Promise<boolean>;
  // A retrospective that never reached an analysis; false when it has one.
  fail(id: string, failure: string): Promise<boolean>;
  // Automatic, with no analysis and no failure, oldest first.
  queuedAutomatic(limit: number): Promise<Retrospective[]>;
  // Automatic, with an analysis, not yet announced.
  runningAutomatic(): Promise<Retrospective[]>;
  // Run by hand or offered, with no analysis and no failure, made before `olderThan`.
  unstarted(olderThan: Date, limit: number): Promise<Retrospective[]>;
  // How many retrospectives of these types ran (reached an analysis) after `since`, in a scope: a
  // customer's, and a repository's within it; every customer's when no customer is named — the
  // "runs since last seen" of a finding that stopped (top-improvements-tool 4.2).
  retrospectiveCount(input: RetrospectiveCountInput): Promise<number>;
  // With an analysis or a failure, not yet announced, oldest first.
  unannounced(limit: number): Promise<Retrospective[]>;
  // Marks it announced and appends the change, at once; false when it already was.
  announce(id: string, change: NewChange): Promise<boolean>;

  // ── follow-ups ──
  // The next in its retrospective's order.
  addFollowUp(followUp: NewFollowUp): Promise<FollowUp>;
  followUps(retrospectiveId: string): Promise<FollowUp[]>;
  unannouncedFollowUps(limit: number): Promise<FollowUp[]>;
  announceFollowUp(retrospectiveId: string, seq: number, change: NewChange): Promise<boolean>;

  // ── proposals and decisions ──
  // With its `proposed` change.
  addProposal(proposal: NewProposal): Promise<Proposal>;
  proposalsOf(retrospectiveId: string): Promise<Proposal[]>;
  // With its `decided` change. Null when the finding already has an accept and this is another,
  // or already has a `fixed` and this is another (`decisions_one_accept`, `decisions_one_fixed`).
  decide(decision: NewDecision): Promise<Decision | null>;
  // A finding's decisions, newest first.
  decisionsOf(findingId: string): Promise<Decision[]>;
  // Why filing the accept's work item failed, kept on the decision.
  setFilingError(decisionId: string, error: string): Promise<void>;
  // Once per decision; false when it already has its work item. Clears the
  // decision's filing error.
  linkWorkItem(
    decisionId: string,
    workItem: { id: string; ref: string },
    filed: boolean,
  ): Promise<boolean>;
  linkOf(decisionId: string): Promise<DecisionWorkItem | null>;

  // ── what the views answer ──
  // A retrospective's findings with what was proposed and decided (`v_findings`).
  findingRows(retrospectiveId: string): Promise<FindingRow[]>;
  // A fingerprint's history in its scope (`v_fingerprints`); null when it was never found.
  history(scope: FingerprintScope): Promise<FingerprintHistory | null>;
  // Every retrospective's findings in the window, newest first (`created_at`, then id), after the
  // cursor, at most `limit`: every filter applied here, so `limit` rows come back when that many
  // match (_plans/retro-findings-tool.md, 4.2).
  findingsAcross(filter: FindingsAcrossFilter): Promise<AcrossFindingRow[]>;

  // ── the bots' feed ──
  // A customer's changes after `after`, in `seq` order, made before `settledBefore`.
  changes(input: {
    customerId: string;
    after: number;
    limit: number;
    settledBefore: Date;
  }): Promise<Change[]>;
}
