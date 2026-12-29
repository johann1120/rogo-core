// What a change request's run tells the tools its step mounts (model-step-tools 1.1): the facts
// of one run of the run tool table (`agent-execution/core/run-tools/RunTools.port.ts`). Each entry
// declares the ones it reads and is bound with those alone; a fact a run does not have is absent
// here, never guessed — a feature's run (an intake) has an owner and a workspace but no change
// request, worktree or phase, so a tool that needs one is refused on it at bind time.

import type {
  RogoToolDescription,
  RogoToolSummary,
} from '../../../agent-execution/core/ports/RogoTools.port.js';
import type {
  SessionToolContext,
  SessionToolResponseLimit,
} from '../../../agent-execution/core/ports/session-tools.js';
import { type BoundFacts, runTool } from '../../../agent-execution/core/run-tools/RunTools.port.js';
import type {
  AreaFiles,
  AreaFilesQuery,
} from '../../../governance/core/code-map-driven-governance/read-scope.js';
import type { GovernanceRunFacts } from '../../../governance/core/run-tools/run-facts.js';
import type { FileDiff } from '../../../shared/core/ports/GitService.port.js';
import type { GitRunFacts, RunScope } from '../../../shared/core/ports/run-git.js';
import type { DoneMeansFacts } from '../activities/release-plan/done-means.js';
import type { RequirementTrace } from '../activities/requirement-proof.js';
import type { CrPart } from '../deliverables/cr-part-names.js';
import type { RunOwner } from '../domain/run-owner.js';
import type { VerificationLimits } from '../domain/verification-limits.js';
import type { MergeResolutionRunFacts } from '../pipeline/base-conflict/run-facts-port.js';
import type { FindingPartsAnswer } from '../review-protocol/finding-target.js';
import type { CrChanges } from '../scope/cr-changes.js';
import type { PhaseChangeSummary, PhaseSeam } from '../scope/phase-changes-read.js';
import type { EditedFiles, FileEdit, RestoredFile } from '../scope/worktree-edits.js';
import type { ContractStepFacts, RunWorkspace } from '../structured-contract/contract.js';
import type { PanelMemberView } from '../structured-contract/panel/disposition.js';
import type { RunCheckFacts } from '../verification/check-runs.js';
import type { Experiments, Screens } from '../verification/experiment-workspace.js';
import type { VerificationFacts } from '../verification/verification-facts.js';

export interface RunRogoTools {
  list(): Promise<readonly RogoToolSummary[]>;
  describe(tools: readonly string[]): Promise<readonly RogoToolDescription[]>;
  call(tool: string, args: Record<string, unknown>): Promise<unknown>;
}

export interface CrRunFacts extends GitRunFacts, GovernanceRunFacts, ContractStepFacts {
  // Whose run this is: an activity's (a change request's step) or a feature's (an intake).
  readonly owner: RunOwner;
  readonly activityType: string;
  // An activity's run only.
  readonly changeRequestId?: string;
  readonly activityRecordId?: string;
  readonly worktreePath?: string;
  readonly crDocsDir?: string;
  readonly phaseId?: string;
  readonly planPhaseId?: string;
  readonly verificationLimits?: VerificationLimits;
  // A feature's run only: the folders it reads.
  readonly workspace?: RunWorkspace;
  // The ceiling one tool result is held to on this run's harness (1.2): every paged answer fits it.
  readonly responseLimit?: SessionToolResponseLimit;
  // What the change request changed in a scope, Rogo's records apart (4.1, `cr-changes.ts`).
  readonly changes?: (scope: RunScope) => Promise<CrChanges>;
  // One of the phase's files put back as it was at the phase's start (4.3, `worktree-edits.ts`).
  readonly restoreFile?: (path: string) => Promise<RestoredFile>;
  // Exact-match edits over several files, all or none (7.1, `worktree-edits.ts`).
  readonly editFiles?: (edits: readonly FileEdit[]) => Promise<EditedFiles>;
  // One part of the change request's record, within the run's upstream and its own attempts (5.1).
  readonly crRecord?: (part: CrPart, id?: string) => Promise<unknown>;
  // The repository's spec patterns (5.7) and what Rogo runs to verify the work (5.8).
  readonly specPatterns?: () => Promise<readonly string[]>;
  readonly verificationFacts?: () => Promise<VerificationFacts>;
  // What a doneMeans may not name (8.2) and the running phase's steps (8.4).
  readonly doneMeansFacts?: () => Promise<DoneMeansFacts>;
  readonly phaseSteps?: () => Promise<unknown>;
  // The checks Rogo runs for the run on its worktree — in the background, its edits held while
  // one runs — with their results, its sandbox and its base's checks (Phase 6, `check-runs.ts`).
  readonly checks?: RunCheckFacts;
  // The run's own experiment workspace, each write and result kept on its record.
  readonly experiments?: Experiments;
  // The screens it can look at, where its repository names a command that shows one.
  readonly screens?: Screens;
  // The run's own dry run (3.1): what its submit would decide on a candidate, judged with the live
  // gate context and session state, nothing saved (`diagnoseSubmission`). Built by the engine.
  readonly checkSubmission?: (candidate: Record<string, unknown>) => Promise<unknown>;
  // The documents the run's renderer writes for a draft (3.2), with line numbers and sections
  // (`previewSubmission`). Built by the engine.
  readonly previewDocument?: (candidate: Record<string, unknown>) => Promise<unknown>;
  // The claims a draft states, checked as the gate checks them on the run's worktree (3.3).
  readonly checkClaims?: (claims: unknown) => Promise<unknown>;
  // The ready-for-review turn answered without a whole resubmit (3.4), bound to the accepted
  // payload's digest and the tree it was accepted on (`withReadinessBinding`). Built by the engine.
  readonly answerReadiness?: (
    input: { acceptedDigest: string; readyCheck: unknown },
    ctx: SessionToolContext,
  ) => Promise<unknown>;
  // A consolidator's panel (9.2): every member's items and what the disposition owes each
  // (`panelItemsOf`), and a disposition judged on its own (`diagnoseDisposition`). Only on a run
  // that consolidates members.
  readonly panelItems?: () => { members: PanelMemberView[] };
  readonly checkDisposition?: (candidate: Record<string, unknown>) => Promise<unknown>;
  // A reviewer's valid finding targets (9.3, `findingPartsOf`): on every run of a reviewer whose
  // findings bind to a part, answering unbound where this run's are not.
  readonly findingParts?: (text?: string) => FindingPartsAnswer;
  // What each phase changed and the files more than one changed (9.4, `phase-changes-read.ts`),
  // one phase's file diff, and every requirement's saved proof (`requirementTraceOf`).
  readonly phaseChanges?: () => Promise<PhaseChangeSummary[]>;
  readonly phaseFileDiff?: (phaseId: string, path: string) => Promise<FileDiff>;
  readonly seams?: () => Promise<PhaseSeam[]>;
  readonly requirementTrace?: () => Promise<RequirementTrace>;
  // An area's files with each folder's policy file (9.5, `areaFilesOf`), asked for in place of the
  // read scope the prompt used to carry inline.
  readonly areaFiles?: (query: AreaFilesQuery) => Promise<AreaFiles>;
  // A merge conflict's run (9.1): its conflicts, a proposal composed and typechecked. Handed by the
  // run's owner (`ConflictProposer`) on a merge resolution's feature run.
  readonly mergeResolution?: MergeResolutionRunFacts;
  readonly rogoTools?: RunRogoTools;
}

// The facts `K` of a change request's run, each present.
export type CrBoundFacts<K extends keyof CrRunFacts> = BoundFacts<CrRunFacts, K>;

/** A run tool over a change request's run facts: `crRunTool({ name, needs: [...], bind })`. */
export const crRunTool = runTool<CrRunFacts>();
