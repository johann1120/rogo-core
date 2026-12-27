// The run's reads of its own work, as the engine is handed them (model-step-tools Phase 4, 5.1): the
// port's types alone, a leaf, so the engine names them without importing what builds them
// (`run-reads.ts`).

import type { RunDecisionStore } from '../../../governance/core/design-decision-driven-governance/decision-read.js';
import type { DocumentProfile } from '../../../governance/core/document-driven-governance/profile.js';
import type { FileDiff } from '../../../shared/core/ports/GitService.port.js';
import type { RunGitReads, RunScope, ScopeRange } from '../../../shared/core/ports/run-git.js';
import type { DoneMeansFacts } from '../activities/release-plan/done-means.js';
import type { RequirementTrace } from '../activities/requirement-proof.js';
import type { CrPart } from '../deliverables/cr-part-names.js';
import type { VerificationLimits } from '../domain/verification-limits.js';
import type { RunUpstream } from '../review-protocol/upstream-reads.js';
import type { RunCheckFacts } from '../verification/check-runs.js';
import type { ExperimentLog } from '../verification/experiment-log.js';
import type { Experiments, Screens } from '../verification/experiment-workspace.js';
import type { VerificationFacts } from '../verification/verification-facts.js';
import type { CrChanges } from './cr-changes.js';
import type { PhaseChangeSummary, PhaseSeam } from './phase-changes-read.js';
import type { ReviewFiles } from './review-repositories.js';
import type { SiblingReads } from './sibling-repositories.js';
import type { EditedFiles, FileEdit, RestoredFile } from './worktree-edits.js';

export interface RunReadsInput {
  readonly changeRequestId: string;
  // The run's own record and its activity type: its earlier attempts are its own to read (5.1).
  readonly activityRecordId: string;
  readonly activityType: string;
  // What the run was handed of its upstream by accepted id: the records it may read (5.1).
  readonly upstream?: RunUpstream;
  readonly worktreePath: string;
  // The change request's docs folder: what a check fingerprint leaves out (6.5).
  readonly crDocsDir?: string;
  // Whether the run writes the worktree (the developer): its checks are not guarded (6.2).
  readonly writesWorktree?: boolean;
  // The run's own check limits; absent, the settings' defaults.
  readonly verificationLimits?: VerificationLimits;
  readonly phaseId: string | null;
  // The plan phase the run works (8.4); absent or null: none.
  readonly planPhaseId?: string | null;
  // A run that experiments: its seat's own workspace, which its checks then run in, and its log.
  readonly experiments?: { readonly seat: string; readonly log: ExperimentLog };
  // The run's gate context: the revise base's reviewed tree and the phase's permitted files are
  // read off it structurally (`reviseOf`, `phaseFiles`).
  readonly gateContext: unknown;
}

export interface RunReads {
  readonly git: RunGitReads;
  readonly reviewFiles?: (working: ReviewFiles) => ReviewFiles;
  readonly resolveScope: (scope: RunScope) => Promise<ScopeRange>;
  readonly changes: (scope: RunScope) => Promise<CrChanges>;
  readonly restoreFile: (path: string) => Promise<RestoredFile>;
  // Exact-match edits over several files, all or none (7.1).
  readonly editFiles: (edits: readonly FileEdit[]) => Promise<EditedFiles>;
  // One part of the change request's record (5.1), within what the run may read.
  readonly crPart: (part: CrPart, id?: string) => Promise<unknown>;
  // The change request's pinned document superset (5.2), as committed at design triage; null
  // before it is pinned or when its bytes do not parse.
  readonly pinnedDocuments: () => Promise<DocumentProfile | null>;
  // The decision store as the change request sees it (5.5).
  readonly decisions: RunDecisionStore;
  // The repository's spec patterns, the defaults when it declares none (5.7).
  readonly specPatterns: () => Promise<readonly string[]>;
  // What Rogo runs at the submit, in local verification, and outside the developer (5.8).
  readonly verificationFacts: () => Promise<VerificationFacts>;
  // What a doneMeans may not name (8.1, 8.2): the required scripts and the submit's commands.
  readonly doneMeansFacts: () => Promise<DoneMeansFacts>;
  // The running plan phase's steps and the earlier attempts' reports (8.4).
  readonly phaseSteps: () => Promise<unknown>;
  // The checks Rogo runs for the run on its worktree, its sandbox and its base's checks (Phase 6).
  readonly checks: RunCheckFacts;
  // The run's experiment workspace; absent on a run that has none.
  readonly experiments?: Experiments;
  // The repository's screens; null when it names no command that shows one.
  readonly screens: () => Promise<Screens | null>;
  // The other repositories the change request's intake read.
  readonly siblings: SiblingReads;
  // What each phase changed, one phase's file diff, and the files more than one changed (9.4).
  readonly phaseChanges: () => Promise<PhaseChangeSummary[]>;
  readonly phaseFileDiff: (phaseId: string, path: string) => Promise<FileDiff>;
  readonly seams: () => Promise<PhaseSeam[]>;
  // Every requirement's proof as the aggregated deliveries saved it (9.4); refused on a run that
  // aggregates no level.
  readonly requirementTrace: () => Promise<RequirementTrace>;
}

export type RunReadsFactory = (input: RunReadsInput) => RunReads;
