// What PipelineView decides from: everything Rogo records about a set of change
// requests, read in a fixed number of queries whatever their count
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a "The facts, in
// one batch"). The CR workflow's own reader; implemented by
// `infrastructure/data/prisma/PrismaPipelineFacts.ts`, faked for the rules.
//
// Facts only: no rule, no word. Temporal is not here — it is asked only what
// the database cannot say, through the health cache.

import type { CrStatus, UnreadableChangeRequest } from '@rogo/api-schemas';
import type { EventLogRow } from '../../../../shared/core/domain/event-log.js';
import type { DefinitionSnapshot } from '../../domain/definition-snapshot.js';
import type { FailureClass } from '../../domain/failure-class.js';
import type { StopPointRow } from '../../domain/stop-point.js';

export interface RecordFacts {
  id: string;
  activityType: string;
  // `in_progress` while it runs (activity-executor.ts), then success, failed,
  // blocked or waiting.
  status: string;
  // `activities.mode`: `system` steps (remote_ci, preview_deploy,
  // phase_committer, cr_closer) record no progress.
  mode: 'agent' | 'system';
  // `input_data.stepKey`: `<stepId>--<activityType>/cycle-<n>`, a phase step's
  // id prefixed `phase-<n>--`. Null on a record written before it existed.
  stepKey: string | null;
  // `input_data.parameters.cycle`, a gate's round.
  cycle: number | null;
  phaseId: string | null;
  // The agent's name, for who has it.
  agentName: string | null;
  correlationId: string | null;
  errorMessage: string | null;
  // The Temporal attempt of this record, and why it failed, typed
  // (_plans/change-request-agent-interface.md 3.2): `step_failed` names the failed attempt with
  // its class. Optional so hand-built facts predating them stay valid; `failureClass` null on a
  // record that did not fail or failed before the column existed.
  attemptNumber?: number;
  failureClass?: FailureClass | null;
  // `output_data`, kept only for the steps a later read needs it of: the
  // design triage (the assurance level a gate's budget is discounted by) and
  // the closer (merged, the PR).
  outputData: Record<string, unknown> | null;
  startedAt: Date | null;
  completedAt: Date | null;
  lastProgressAt: Date | null;
  createdAt: Date;
}

export interface PhaseFacts {
  id: string;
  number: number;
  status: string;
}

export interface TicketFacts {
  id: string;
  // human | auto_session | user_session | ask (a run asked the person, 05-asking-the-person)
  kind: 'human' | 'auto_session' | 'user_session' | 'ask';
  activityType: string;
  phaseId: string | null;
  stepKey: string | null;
  assigneeUserId: string | null;
  createdAt: Date;
}

import type { CrStateProjection } from '../../ports/CrStateReader.port.js';

export interface ChangeRequestFacts {
  hostMerge?: { sha: string; at: string };
  mergeOrders?: import('@rogo/api-schemas').CrViewMergeOrder[];
  overlapSources?: import('./overlap-sources.js').OverlapSources | null;
  overlapIdentity?: ReturnType<typeof import('./overlap-identity.js').overlapIdentityOf>;
  // Selected only through frozen step identities and their durable delivery/evidence references.
  design?: import('./areas.js').DesignOutputs;
  projection?: CrStateProjection;
  id: string;
  number: number;
  repositoryId: string;
  title: string;
  status: CrStatus;
  // `metadata.areas`, `unmapped` left out, in order.
  declaredAreas: string[];
  definition: DefinitionSnapshot | null;
  // The CR's own pin; the design triage's output carries the derived level.
  assuranceLevelPin: number | null;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  pausedAt: Date | null;
  // Who started it, set by the start's claim (`claimStart`): a draft with it set is being
  // started — the claim is its reservation, and it counts as started work for the overlap hold
  // (_plans/functional-areas/functional-area-hierarchy.md, 1.13). Null for an unclaimed draft.
  startedBy: string | null;
  // Its stop point (_plans/mvp-rework/10-cr-orchestration.md): the stop its start was given, when
  // its run reached it, and its release claim. Optional so hand-built facts predating it stay
  // valid: absent reads as no stop.
  stop?: StopPointRow;
  prUrl: string | null;
  // What it was written against (_plans/initiatives-and-epics/detailed-design-stage4.md,
  // 7b): the intake's pin for its repository, and the commit its branch is
  // built on. Null when not recorded.
  briefSha: string | null;
  baseSha: string | null;
  // Its start commit: the `request_intake` record's `deliveredSha`, the commit
  // that gave the branch its brief. Its parent is the base of a CR started
  // before `base_sha` was recorded (`core/pipeline/basis.ts`).
  startSha: string | null;
  // Every activity record, oldest first.
  records: RecordFacts[];
  // Phases not superseded, by number.
  phases: PhaseFacts[];
  // Pending tickets only, oldest first.
  tickets: TicketFacts[];
  // The newest two `cr.blocked` / `cr.gate.max_cycles` events, newest first.
  parks: EventLogRow[];
  // Finished sessions summed with the null rule of `domain/request-cost.ts`:
  // one unpriced session makes it null; 0 with none.
  costUsd: number | null;
  // `phase_changes.files` of phases not superseded, `pipeline: false` only.
  changedFiles: string[];
  // The same phases' changes as evidence of the files its work touches
  // (_plans/dispatcher-keeps-work-moving.md, 6.2; `changeEvidenceOf`): a rename by both paths, and
  // why it may not be all of them (a committed phase with no capture, a rename with no former path).
  changeEvidence: import('./work-files.js').ChangeEvidence;
  // A person's open step-in, stopped and waiting for their carry-on
  // (_plans/mvp-rework/04-join-any-session.md), read from `step_ins`. Absent or null: none.
  stepIn?: StepInFacts | null;
}

export interface StepInFacts {
  id: string;
  // The person's `sub`.
  by: string;
  // When the run stopped for it.
  since: Date;
  conversationId: string | null;
}

// A merge commit on a repository's default branch that no closer recorded:
// what names it as a change request's merge when a person merged it on the
// host (`BaseMoves`, Phase 5 of _plans/functional-areas/functional-area-hierarchy.md).
export interface HostMerge {
  at?: string;
  sha: string;
  // The pull request its subject names: `Merge pull request #n from …`, or a
  // squash's trailing `(#n)`. Null for none.
  pullRequest: number | null;
  // The branches whose head is its second parent, as the clone mirrors origin:
  // the branch it merged. Empty for a commit with one parent.
  branches: readonly string[];
}

// The completed CRs to keep beside the open ones (`open`): a completed CR is
// started work until its merge is seen (Phase 5, 1.7). Those the closer
// integrated without merging (its PR open, or its branch pushed for a person
// to merge) and that are not `seen` — the CRs whose merge the reader (the
// Dispatcher) has already seen. One the closer merged is seen at once; one it
// did not integrate lands nothing, so nothing waits for it.
export interface UnmergedOptions {
  seen: readonly string[];
}

export type FactsAsked = 'design' | 'overlap';

export interface PipelineFactsReader {
  history(input: {
    repositoryIds: string[];
    cursor?: string;
    limit: number;
  }): Promise<{ facts: ChangeRequestFacts[]; nextCursor: string | null }>;
  // Every CR of these repositories whose status is not terminal (drafts
  // included), and those completed at or after `doneSince`; with `unmerged`,
  // also those completed and not merged as it says, whenever they completed.
  open(input: {
    repositoryIds: string[];
    doneSince: Date;
    unmerged?: UnmergedOptions;
  }): Promise<ChangeRequestFacts[]>;
  // These CRs, whatever their status; an unknown id is left out. The accepted design, and with
  // `overlap` its sources and identity too, are the costly reads: only when asked for.
  byIds(changeRequestIds: string[], asked?: FactsAsked): Promise<ChangeRequestFacts[]>;
  // Every CR of these repositories with no durable state projection: what `open`
  // and `byIds` leave out, for a page to show as an error instead.
  unreadable(repositoryIds: string[]): Promise<UnreadableChangeRequest[]>;
  // Of these commits, the merges of the repository's change requests, as the
  // closer recorded them (`mergeSha` of its record): sha to change request id.
  // What `BaseMoves` names a landed commit by (stage 4, 7b).
  mergedBy(repositoryId: string, shas: readonly string[]): Promise<Map<string, string>>;
  // Of these merges no closer recorded, the ones a person made of the
  // repository's change requests on the host: by the pull request its subject
  // names (the CR's `pr_url`), else by the branch its second parent heads (the
  // CR's feature branch). Sha to change request id.
  mergedOnHost(repositoryId: string, merges: readonly HostMerge[]): Promise<Map<string, string>>;
  // Per activity type, the `percentile` (0..1) of the durations in ms of its
  // records that completed since `since`; a type with fewer than `minRuns` of
  // them is left out.
  typicalDurations(input: {
    since: Date;
    percentile: number;
    minRuns: number;
  }): Promise<Map<string, number>>;
}
