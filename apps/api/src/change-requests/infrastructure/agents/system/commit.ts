// phase_committer handler. Stages + commits the worktree, pushes the feature
// branch, and records commitSha/commitMessage on the ImplementationPhase. A
// phase that produced no diff is not an error (committed:false).

import type { ScopeVerdictWire } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { capList, fitPayload } from '@rogo/audit-events';
import type { AgentContext, AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import { compileAreaIndex } from '../../../../governance/core/code-map-driven-governance/area-map.js';
import {
  checkContainment,
  describeVerdict,
} from '../../../../governance/core/code-map-driven-governance/containment.js';
import { getLogger } from '../../../../logger.js';
import { getRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import { emitAudit } from '../../../../platform/core/ports/AuditEmitter.port.js';
import { withRunContext } from '../../../../run-context.js';
import type { IGitService } from '../../../../shared/core/ports/GitService.port.js';
import {
  completionHandoffReason,
  completionParkOf,
} from '../../../core/doer-reviewer/completion-routing.js';
import { recordCompletion } from '../../../core/doer-reviewer/delivery.js';
import type { SystemResultOutput } from '../../../core/domain/activity-output.js';
import { phaseCommitMessage } from '../../../core/domain/code-commit-message.js';
import {
  type CoherenceBreach,
  changedFilesFromDiff,
  checkPlannedFilesTouched,
} from '../../../core/domain/cross-phase-oracle.js';
import { gitLimitsForCr } from '../../../core/domain/git-limits.js';
import { PHASE_DIFF_BYTE_CAP, type PhaseChangedFile } from '../../../core/domain/phase-changes.js';
import { isPipelineRecord } from '../../../core/domain/pipelineRecords.js';
import { getChangeRequestService } from '../../../core/ports/ChangeRequestService.port.js';
import { getPhaseService } from '../../../core/ports/PhaseService.port.js';
import { exportProvenanceOf } from '../../../core/review-protocol/export-provenance.js';
import { systemScopeAssessment } from '../../../core/scope/system-scope-assessment.js';
import { designProposedAreas } from '../../../core/structured-contract/prior-outputs.js';

import {
  type AreaCheckOutcome,
  computeFunctionalAreaCheck,
  readCrDiff,
} from './functional-area-check.js';
import { judgePlanAdherence } from './plan-adherence-judge.js';

function failed(errorMessage: string): AgentResult {
  getLogger().warn({ reason: errorMessage }, 'phase_committer.refused');
  return { status: 'failed', outputData: null, artifacts: [], errorMessage };
}

type PhaseContext = NonNullable<AgentContext['phase']>;

// How many of a phase's paths its commit line names; the count is always there.
const COMMIT_LINE_PATHS = 50;
export async function commitHandler(context: AgentContext, git: IGitService): Promise<AgentResult> {
  const phase = context.phase;
  if (!phase) return failed('phase_committer ran outside a phase workflow (no phase context)');
  // The phase joins the step's frame: every line below names it.
  return withRunContext({ phaseId: phase.phaseId }, () => commitPhase(context, git, phase));
}

async function commitPhase(
  context: AgentContext,
  git: IGitService,
  phase: PhaseContext,
): Promise<AgentResult> {
  const [cr, repo] = await Promise.all([
    getChangeRequestService().findById(context.changeRequestId),
    getRepositoryService().findById(context.repositoryId),
  ]);
  if (!cr || !repo) return failed('phase_committer: change request or repository not found');

  const featureBranch = cr.featureBranchName;
  if (!featureBranch) return failed('phase_committer: CR has no feature branch');

  // What the phase changed, from the plan (phaseCommitMessage): phaseName lives on the row (not on
  // context.phase) — fall back to the description. Never a step key (cr-lands-as-one-commit 1.4).
  const phaseRow = await getPhaseService().findById(phase.phaseId);
  const phaseName = phaseRow?.phaseName ?? phase.description;
  const message = phaseCommitMessage({
    crNumber: context.changeRequestNumber,
    phaseNumber: phase.phaseNumber,
    phaseName,
    description: phase.description,
  });

  // Whole-tree commit on purpose: the phase's source changes are the point. The CR folder is
  // Rogo's and never in a commit (the git adapter leaves it out), so nothing of it is swept here.
  const { committed, sha } = await git.commitAll(context.worktreePath, message, {
    expectedBranch: featureBranch,
    repoId: repo.id,
  });
  // The feature branch carries develop's history even with no new commit, so
  // pushing is safe + idempotent regardless of `committed`.
  const gitLimits = await gitLimitsForCr(context.changeRequestId);
  const pushStartedAt = Date.now();
  await git.pushBranch(repo.id, repo.repoUrl, featureBranch, {
    retry: gitLimits.push,
  });
  const pushMs = Date.now() - pushStartedAt;
  // The phase's own files, for its `phase.committed` fact; null when nothing
  // was committed or they could not be read.
  let phaseFiles: readonly PhaseChangedFile[] | null = null;
  if (committed && sha) {
    await getPhaseService().recordCommit(phase.phaseId, sha, message);
    // activity-cards-rework Phase 3 — capture what this commit changed while
    // the worktree still exists: the exact `parent..sha` range, every file
    // with its pipeline flag, and the code files' diffs. Served from the
    // store for ever after. Best-effort: a capture hiccup must not fail a
    // commit that already landed.
    phaseFiles = await capturePhaseChanges(context, git, phase.phaseId, sha);
  }
  // The commit and push outcome (run-logging 7.3): sha, branch and the files it carried — the
  // count always, the paths up to COMMIT_LINE_PATHS (null when they could not be read).
  getLogger().info(
    {
      phaseNumber: phase.phaseNumber,
      committed,
      sha,
      branch: featureBranch,
      pushMs,
      files: phaseFiles?.length ?? null,
      paths: phaseFiles?.slice(0, COMMIT_LINE_PATHS).map((file) => file.path) ?? null,
    },
    'phase_committer.committed',
  );

  // One diff, two readers. Fetched here rather than inside each so the
  // consistency oracle and the scope verdict can never disagree about what
  // this phase changed.
  const diff = await readCrDiff(context, git, cr.targetBranch);

  // G6 — cross-phase consistency oracle. Runs INSIDE this existing activity
  // (replay-safe — workflow command sequence is unchanged) so a phase that
  // drifts off its plan is flagged. Best-effort: never fail an otherwise-good
  // commit on an oracle hiccup.
  const coherenceBreaches = await runConsistencyOracle(context, diff);

  // Code map Phase 7.2 — compute, record, move on. The commit has already
  // happened and proceeds either way: an out-of-area change is a fact for the
  // reviewer to judge, not a fault to fail the run on (R5.5).
  const scopeVerdict = await computeScopeVerdict(context, diff);

  // The CR functional area list against what the change wrote (15-functional-domain-gates): the
  // phase's findings fail the commit — the commit has landed, and the CR parks here for a redo of
  // the phase — and the before-PR findings ride on the record for the merge gate. Fails closed:
  // a check that cannot be computed fails the step, never passes it.
  const areaCheck = await computeFunctionalAreaCheck(context, git, cr, featureBranch, diff);

  if (committed && sha) {
    emitPhaseCommitted(context, phase.phaseId, sha, phaseFiles, scopeVerdict, coherenceBreaches);
  }

  const outputData: SystemResultOutput = {
    shape: 'system_result',
    summary: committed ? `committed ${sha ?? ''} on ${featureBranch}` : 'nothing to commit',
    committed,
    sha,
    branch: featureBranch,
    coherenceBreaches,
    scopeVerdict,
    ...(areaCheck.kind === 'checked' && { functionalAreaCheck: areaCheck.check }),
  };
  const assessment = await systemScopeAssessment(context, areaCheck);
  const recordedOutput =
    assessment === undefined
      ? outputData
      : recordCompletion(outputData, {
          assessments: [assessment],
          current: assessment.inputDigest,
          sourceAssessments: [{ source: 'scope', inputDigest: assessment.inputDigest }],
        });
  const handoff =
    assessment?.eligible === false
      ? { kind: 'handoff_incomplete' as const, assessment }
      : undefined;
  let refusal: string | null = null;
  if (assessment === undefined) refusal = functionalAreaRefusal(areaCheck);
  else if (handoff !== undefined) refusal = completionHandoffReason(handoff);
  if (refusal !== null) {
    return {
      status: 'failed',
      outputData: recordedOutput,
      artifacts: [],
      errorMessage: refusal,
      ...(handoff === undefined ? {} : { parkOutcome: completionParkOf(handoff) }),
    };
  }
  return { status: 'success', outputData: recordedOutput, artifacts: [] };
}

// The message a failed check says, or null when the commit stands.
function functionalAreaRefusal(outcome: AreaCheckOutcome): string | null {
  if (outcome.kind === 'failed') {
    return `phase_committer: the functional area check could not be computed (${outcome.reason}); the commit is not passed blind`;
  }
  if (outcome.kind === 'skipped' || outcome.check.phase.length === 0) return null;
  return [
    'phase_committer: the phase left the code map out of step with the functional area list:',
    ...outcome.check.phase.map((finding) => `- ${finding.rule}: ${finding.message}`),
  ].join('\n');
}

// git's empty tree — the parent a root commit is diffed against.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

// Returns the files it captured, or null when the capture failed.
async function capturePhaseChanges(
  context: AgentContext,
  git: IGitService,
  phaseId: string,
  sha: string,
): Promise<readonly PhaseChangedFile[] | null> {
  let captured: readonly PhaseChangedFile[] | null = null;
  try {
    const parentSha = (await git.commitParent(context.repositoryId, sha)) ?? EMPTY_TREE;
    const rows = await git.changedFiles(
      context.repositoryId,
      context.changeRequestId,
      parentSha,
      sha,
    );
    const provenance = await exportProvenanceOf(context);
    const files: PhaseChangedFile[] = rows.map((row) => ({
      ...row,
      pipeline: isPipelineRecord(row.path, provenance),
    }));
    // Read is what the fact needs; the store write below may still fail.
    captured = files;
    // The code files' diffs only — the pipeline records are counted, never
    // read. Concatenated in row order, cut at the byte cap.
    let diff = '';
    let truncated = false;
    for (const file of files) {
      if (file.pipeline) continue;
      const one = await git.fileDiff(
        context.repositoryId,
        context.changeRequestId,
        parentSha,
        sha,
        file.path,
      );
      truncated ||= one.truncated;
      const next = diff + one.diff;
      if (Buffer.byteLength(next, 'utf8') > PHASE_DIFF_BYTE_CAP) {
        truncated = true;
        break;
      }
      diff = next;
    }
    await getChangeRequestService().recordPhaseChanges({
      phaseId,
      parentSha,
      sha,
      files,
      diff,
      truncated,
      createdAt: new Date(),
    });
  } catch (error) {
    getLogger().warn({ sha, err: error }, 'agent.phase.changes.capture_failed');
  }
  return captured;
}

// `phase.committed` (_plans/cr-retro/detailed-design.md §4, 1.8b). `files`,
// `additions` and `deletions` are the PHASE's own range (`parent..sha`, the
// capture above); the scope fields are CUMULATIVE — the verdict and the
// breaches are read from the CR's whole diff against its target branch, so a
// later phase repeats an earlier one's out-of-scope paths. Files that could not
// be read go out as none, said by `truncated`. Built whole inside the guard: a
// fact that cannot be built is dropped, never the commit.
function emitPhaseCommitted(
  context: AgentContext,
  phaseId: string,
  sha: string,
  phaseFiles: readonly PhaseChangedFile[] | null,
  verdict: ScopeVerdictWire,
  coherenceBreaches: readonly CoherenceBreach[],
): void {
  try {
    const files = capList(
      (phaseFiles ?? []).map((file) => file.path),
      100,
    );
    const outOfScope =
      verdict.kind === 'checked'
        ? verdict.files.filter((file) => file.status === 'out-of-scope').map((file) => file.path)
        : [];
    const out = capList(outOfScope, 50);
    const payload = {
      phaseId,
      commitSha: sha,
      files: files.items,
      filesTotal: files.total,
      additions: (phaseFiles ?? []).reduce((sum, file) => sum + file.additions, 0),
      deletions: (phaseFiles ?? []).reduce((sum, file) => sum + file.deletions, 0),
      outOfScope: out.items,
      outOfScopeTotal: verdict.kind === 'checked' ? verdict.outOfScope : 0,
      unexpectedAreas: capList(verdict.kind === 'checked' ? verdict.unexpectedAreas : [], 20).items,
      coherenceBreaches: coherenceBreaches.length,
      ...(phaseFiles === null && { truncated: true }),
    };
    emitAudit({
      type: 'phase.committed',
      subject: {
        changeRequestId: context.changeRequestId,
        activityRecordId: context.activityRecordId,
        activityType: context.activityType,
        phaseId,
      },
      correlationId: context.correlationId,
      payload: fitPayload(payload, ['files', 'outOfScope', 'unexpectedAreas']),
    });
  } catch (error) {
    // The record never fails the work.
    getLogger().warn({ err: error, sha }, 'phase_committer.audit_failed');
  }
}

// What actually changed, against the areas the assessment named. Never throws
// and never blocks: a verdict this could not compute is recorded as one that
// could not be computed, which is still more honest than a silent pass.
async function computeScopeVerdict(
  context: AgentContext,
  diff: string | null,
): Promise<ScopeVerdictWire> {
  if (diff === null) return { kind: 'unavailable', reason: 'the phase diff could not be read' };
  try {
    const changed = changedFilesFromDiff(diff);
    const index = await compileAreaIndex(context.worktreePath);
    const verdict = checkContainment(changed, expectedAreas(context), index);
    getLogger().info(
      {
        changedFiles: changed.length,
        verdict: verdict.kind,
        ...(verdict.kind === 'checked' && {
          outOfScope: verdict.outOfScope,
          unexpectedAreas: verdict.unexpectedAreas,
        }),
        evidence: describeVerdict(verdict),
      },
      'agent.phase.scope_verdict',
    );
    return verdict;
  } catch (error) {
    getLogger().warn({ err: error }, 'phase_committer.scope_verdict.unavailable');
    return {
      kind: 'unavailable',
      reason: errorMessage(error),
    };
  }
}

// The intake's classification, widened by the areas the approved design
// added to the map (architect-grooms-the-code-map Phase 4). The intake ran
// before those areas existed, so without this every file under a new area
// would be reported as landing somewhere the CR did not name — the opposite
// of the signal a CR that adds an area should send. Unclassified stays
// unclassified: a proposed area is not a substitute for an intake.
function expectedAreas(context: AgentContext): AgentContext['areas'] {
  if (context.areas === null) return null;
  const proposed = designProposedAreas(context.priorOutputs);
  if (proposed.length === 0) return context.areas;
  return {
    primary: context.areas.primary,
    touched: [...new Set([...context.areas.touched, ...proposed])],
  };
}

// Deterministic checks (always) + the sampled LLM judge (opt-in). Returns the
// breaches found; logs a structured `agent.phase.consistency` line.
async function runConsistencyOracle(
  context: AgentContext,
  diff: string | null,
): Promise<CoherenceBreach[]> {
  const phase = context.phase;
  if (!phase || diff === null) return [];
  try {
    const declaredScope = phase.files;
    const changed = changedFilesFromDiff(diff);
    const breaches = checkPlannedFilesTouched(declaredScope, changed);

    const judgment = await judgePlanAdherence(phase.description, diff);
    if (judgment.status === 'judged' && !judgment.satisfiesPlan) {
      breaches.push({ code: 'plan_not_satisfied', detail: judgment.reason });
    }

    getLogger().info(
      {
        phaseNumber: phase.phaseNumber,
        declaredFiles: declaredScope.length,
        changedFiles: changed.length,
        breaches: breaches.length,
        llmChecked: judgment.status === 'judged',
        // `failed`: the judge was asked and gave nothing usable — not the same as `off`.
        llmJudge: judgment.status,
        ...(judgment.status === 'failed' && { llmJudgeDetail: judgment.detail }),
      },
      'agent.phase.consistency',
    );
    return breaches;
  } catch (error) {
    getLogger().warn({ err: error }, 'agent.phase.consistency.failed');
    return [];
  }
}
