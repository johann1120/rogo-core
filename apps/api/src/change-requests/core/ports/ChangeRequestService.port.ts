import type { StopPointSource } from '@rogo/api-schemas';
import type {
  ChangeRequest,
  ListedChangeRequest,
  ListOpts,
  Page,
} from '../../../shared/core/domain/types.js';
import type { Carried } from '../../../work-tracking/core/domain/carried.js';
import type { AssuranceLevel } from '../domain/assurance-level.js';
import type { RecordedDefinition } from '../domain/definition-snapshot.js';
import type {
  CreateChangeRequestInput,
  CreateDraftWithIntakeInput,
  RestateDraftInput,
} from '../domain/inputs.js';
import type { PhaseChanges } from '../domain/phase-changes.js';
import type { StopArrival } from '../domain/stop-arrival.js';
import type { StopAfter } from '../domain/stop-point.js';

// CR lifecycle metadata. The workflow id is derived; projected CrState owns status.
export interface ChangeRequestDetailsPatch {
  title?: string;
  requirements?: string;
  assuranceLevelPin?: AssuranceLevel | null;
}

// `repositoryIds`: only the CRs of these repositories (a customer's, which the
// caller resolves through the org directory); none given, every CR.
export interface ChangeRequestListOpts extends ListOpts {
  repositoryIds?: readonly string[];
}

export interface IChangeRequestService {
  list(opts?: ChangeRequestListOpts): Promise<Page<ListedChangeRequest>>;
  findById(id: string): Promise<ChangeRequest | null>;
  // The CR whose RECORDED branch this is, in this repository — how a pushed
  // ref is mapped back to its CR. Never parses the name.
  findByFeatureBranch(repositoryId: string, branch: string): Promise<ChangeRequest | null>;
  // Inserts a draft row with its brief. No branch, no worktree: those are cut
  // when it starts (`cutBranch`), from the base's head of that moment
  // (stage 2, chunk 4c).
  create(input: CreateChangeRequestInput, createdBy?: string | null): Promise<ChangeRequest>;
  // A draft with its intake result, in one transaction (see the input). The
  // same `originKey` twice returns the first CR with `created: false`.
  createDraftWithIntake(
    input: CreateDraftWithIntakeInput,
    createdBy: string | null,
  ): Promise<{ changeRequest: ChangeRequest; created: boolean }>;
  // Makes the draft's branch and worktree from its target branch's head, or
  // sits the new branch on `from` (a seed's bundle tip). Refuses a CR that
  // already has a branch.
  cutBranch(id: string, from?: string): Promise<ChangeRequest>;
  // The rows of the given CRs, in one read, each with its repository's name.
  // A CR that no longer exists is left out.
  findSummaries(
    ids: readonly string[],
    repositoryIds?: readonly string[],
  ): Promise<(ChangeRequest & { repositoryName: string })[]>;
  // CRs of the given repositories by number (`51`, `CR-51`) or by words of
  // the title, newest first.
  search(input: {
    repositoryIds: readonly string[];
    q: string;
    limit: number;
  }): Promise<(ChangeRequest & { repositoryName: string })[]>;
  // Removes the worktree then deletes the row.
  delete(id: string): Promise<void>;
  // One-surface UX: update the request text (rewrites the worktree's
  // requirements.md, or the row's brief on a draft with no branch yet) and/or
  // the title (display only — slug/branch/worktree
  // paths stay as minted at create), and/or the operator's assurance-level
  // pin for this CR (review-levels: the pin wins over the triage's derived
  // level; null clears it). Callers own the editability guard.
  updateDetails(id: string, patch: ChangeRequestDetailsPatch): Promise<ChangeRequest>;
  // Records the request kind (bug | feature | change | chore) on its own
  // column. Separate from mergeMetadata: kind is filtered and indexed, so it
  // is a column, and the caller says so explicitly rather than relying on a
  // metadata key being mirrored behind its back.
  setKind(id: string, kind: string): Promise<ChangeRequest>;
  // Shallow-merges into the JSONB `metadata` column. Today's only writer is
  // the request-intake PERSIST stage recording the code-map
  // classification under `areas`.
  mergeMetadata(id: string, patch: Record<string, unknown>): Promise<ChangeRequest>;
  // Records the integration outcome of cr_closer (Phase 8). Writes pr_url;
  // the merge sha has no column and stays in the activity outputData.
  setPrUrl(id: string, prUrl: string): Promise<ChangeRequest>;
  // Phase 6 — the definitions a CR runs on, frozen at /start. Written before
  // the workflow starts; read by the snapshot read model and by redo.
  recordDefinition(id: string, definition: RecordedDefinition): Promise<void>;
  readDefinition(id: string): Promise<RecordedDefinition | null>;
  // The commit its branch is built on (_plans/initiatives-and-epics/detailed-design-stage4.md,
  // 7b): written by start from the branch just cut, by an update from main,
  // and once, lazily, for a CR started before 7b (`core/pipeline/basis.ts`).
  recordBaseSha(id: string, sha: string): Promise<void>;
  // Rewrites a draft nobody started from a rework's intake result (stage 4, 9b), in one
  // transaction: the row's title, brief, kind, classification (origin kept) and brief_sha, its
  // `request_intake` record's output, and its change-request-scoped pins. Null when it is not a
  // draft nobody claimed: nothing was written.
  restateDraft(id: string, input: RestateDraftInput): Promise<ChangeRequest | null>;
  // Start is claimed once (stage 4, 7a, "Start is claimed once"): sets `started_by` only on a
  // canonical draft nobody claimed (`started_by` null), under the CR row lock.
  // False: not a canonical draft, its checkpoint is missing, or someone else has it.
  // `stopAfter`: the stop the admission gave it, written with the claim
  // (_plans/mvp-rework/10-cr-orchestration.md).
  claimStart(
    id: string,
    by: string,
    stopAfter?: StopAfter | null,
    source?: StopPointSource,
  ): Promise<boolean>;
  // Return only this actor's exact arrival claim after an undelivered/refused release.
  giveBackRelease(id: string, by: string, arrival: StopArrival): Promise<void>;
  // `recover_cr`'s restart (10): `stopped_at` cleared, and the release too unless `keepRelease`
  // (a run recovered after its release keeps reading implementing).
  resetStopPoint(id: string, keepRelease: boolean): Promise<void>;
  // Gives a claim back, only while it is still `by`'s and the CR is still a draft: a start that
  // failed before its workflow was asked for.
  releaseStart(id: string, by: string): Promise<void>;
  // What its start carried (7a, `Carried`), kept on the row.
  recordCarried(id: string, carried: Carried): Promise<void>;
  // A started CR with no state record (stranded on an older workflow version) back to a draft
  // nobody claimed, in one transaction: its intake result, pins, similarity entry, notifications
  // and event log kept; every other activity record and what hangs off the run (phases, tickets,
  // evidence, control inputs, produced documents, redo requests, base conflicts, review threads,
  // step-ins, asks, its preview lease) deleted; its functional area list back to intake's; the
  // start's columns cleared; a draft state record written. Branch, worktree, base and PR stay.
  // False when it is not that (it has a state record, nobody started it, or it has no intake
  // result): nothing was written.
  resetStrandedToDraft(id: string): Promise<boolean>;
  // activity-cards-rework Phase 3 — what a phase changed, captured by the
  // phase committer the moment its commit lands (`phase_changes`, its own
  // table so the snapshot's phase rows stay light) and served from here for
  // ever after: the worktree is gone once the CR closes. Idempotent per
  // phase — a redo's later commit replaces the row.
  recordPhaseChanges(changes: PhaseChanges): Promise<void>;
  phaseChanges(phaseId: string): Promise<PhaseChanges | null>;
}

let _impl: IChangeRequestService | undefined;

export function registerChangeRequestService(impl: IChangeRequestService): void {
  _impl = impl;
}

export function getChangeRequestService(): IChangeRequestService {
  if (!_impl) {
    throw new Error('IChangeRequestService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetChangeRequestService(): void {
  _impl = undefined;
}
