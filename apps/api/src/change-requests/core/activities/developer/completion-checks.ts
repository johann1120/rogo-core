// The developer's own completion check (headless-completion-checks Phase 8):
// the target repo's checks pass on the change BEFORE the session closes.
//
// Without it, a lint or typecheck failure surfaced only at
// `local_verification`, a system step after the developer's session had
// ended, and every rejection was a whole new developer run that re-read the
// plan and the code (prod CR-1, phase 1). Here the same failure is the next
// prompt of the run that wrote the code.
//
// It runs the same quick gate as phase `local_verification`: settings.verification commands,
// else check:quick (falling back to check, then lint / typecheck / test). Final verification
// runs check and the managed required scripts. An install the environment
// broke is not the model's to fix: the workspace reports it as unavailable and
// no follow-up is sent (review-gate-robustness 5a).

import type {
  CompletionAssessment,
  CompletionBinding,
  SubmitFileChangesInput,
} from '@rogo/api-schemas';
import { isRecord, tail } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../../logger.js';
import { payloadDigest } from '../../../../shared/core/domain/content-digest.js';
import { failureEvidence } from '../../../../shared/core/domain/failure-evidence.js';
import { assessCompletion, reassessCompletion } from '../../doer-reviewer/completion-assessment.js';
import {
  completionBindingOf,
  verificationCompletion,
} from '../../doer-reviewer/completion-facts.js';
import { completionHandoffReason } from '../../doer-reviewer/completion-routing.js';
import { readDoerDelivery } from '../../doer-reviewer/delivery.js';
import { recordedChecksCompletion } from '../../doer-reviewer/recorded-check-completion.js';
import { CHECK_FINGERPRINT_EXCLUSION, fingerprintDigests } from '../../domain/check-fingerprint.js';
import {
  interpretVerification,
  type VerificationInterpretation,
} from '../../domain/verification-policy.js';
import { LEVEL_REGISTRY } from '../../levels/registry.js';
import type { VerificationCheck, VerificationResult } from '../../ports/VerificationRunner.port.js';
import { REQUIREMENT_SPECS_CHECK_ID } from '../../structured-contract/checks/requirement-specs.js';
import {
  type CompletionLimitsContext,
  completionLimits,
  fixUpFollowUpBound,
} from '../../structured-contract/completion/completion-check.js';
import {
  type CompletionCheck,
  type CompletionContext,
  type CompletionFinding,
  type CompletionWorkspace,
  type IoCheckRun,
  nextJudgeRound,
  type RunBoundCompletionCheck,
  type ValidationRecordStore,
  withRepoCheck,
} from '../../structured-contract/index.js';
import { acceptedPhaseWork } from '../accepted-plan.js';
import { readSavedRequirementProof, requirementCompletion } from '../requirement-proof.js';
import type { DeveloperGateContext } from './gate.js';
import { developerLevel } from './level.js';

// What the follow-up repeats of the failing output — the bound every other
// repeated tool text has.
const FAILURE_TEXT_MAX = 2000;
type RepoCheckOutcome = 'passed' | 'failed' | 'unavailable' | 'nothing_to_run';

// Consume the submit's prepared scope facts before a command can propose a broader repair.
export const scopeCompletionCheck: CompletionCheck<
  unknown,
  { scopeCompletion?: CompletionAssessment }
> = {
  id: 'developer.scope-completion',
  check(ctx) {
    const prepared = ctx.gateContext.scopeCompletion;
    if (prepared === undefined) return null;
    const assessment = reassessCompletion(prepared, {
      transition: 'finish_attempt',
      targetAttempt: ctx.run.activityRecordId ?? null,
    });
    if (assessment === null || assessment.eligible) return null;
    const handoff = { kind: 'handoff_incomplete' as const, assessment };
    if (repairableHere(assessment))
      return {
        checkId: this.id,
        assessment,
        message: `Repair the demonstrated scope findings only within their permitted files, then call \`${ctx.submitTool}\` again: ${completionHandoffReason(handoff)}. Diagnostics grant no additional scope.`,
      };
    return {
      checkId: this.id,
      assessment,
      handoff,
      message: `The accepted report retains an unresolved scope condition: ${completionHandoffReason(handoff)}. Use its owning correction; verification diagnostics grant no additional files.`,
    };
  },
};

function repairableHere(assessment: CompletionAssessment): boolean {
  return assessment.unresolved.every((action) =>
    ['repair_here', 'scoped_revise'].includes(action.owner.capability),
  );
}

function runDeliveries(
  ctx: CompletionContext,
): Pick<CompletionBinding, 'deliveries' | 'deliveryDigests'> {
  const recordId = ctx.run.activityRecordId;
  return {
    deliveries: [
      ...(ctx.run.upstream ?? []),
      ...(recordId === undefined ? [] : [{ level: developerLevel.id, recordId }]),
    ],
    deliveryDigests: [
      ...(ctx.run.deliveryDigests ?? []),
      ...(recordId === undefined ? [] : [{ recordId, digest: payloadDigest(ctx.submitted) }]),
    ],
  };
}

// The work a delivery that completes the change may put right itself: a final fix's is every
// phase's of the accepted plan, a last phase's is that phase's own files.
function namedProofWork(gate: DeveloperGateContext): string[] {
  if (gate.finalFix !== true) return [...(gate.phaseFiles ?? [])];
  return [
    ...new Set(
      (gate.requirementSpecs?.plan?.phases ?? []).flatMap((phase) => acceptedPhaseWork(phase)),
    ),
  ];
}

/**
 * The delivery that completes the change holds what its requirements name, at its own submit
 * (designed-tests-decide-merge-gate-runs-check 3.4): the plan's last phase and a final fix are
 * assessed on the delivery as it is saved, with the adapters the code review reads. A named spec
 * or a named test missing inside the delivery's own work refuses the submit, so the developer
 * writes it in its session; one outside it ends the attempt on its owning correction. A final fix
 * holds its recorded checks too. An earlier phase is not held: a later phase may still land it.
 */
export function namedProofCheck(
  deliveryOf: (payload: SubmitFileChangesInput, gate: DeveloperGateContext) => unknown,
): CompletionCheck<SubmitFileChangesInput, DeveloperGateContext> {
  const id = 'developer.named-proof';
  return {
    id,
    check(ctx) {
      const policy = ctx.run.completionPolicy;
      const recordId = ctx.run.activityRecordId;
      const payload = ctx.submitted;
      const finalFix = ctx.gateContext.finalFix === true;
      if (
        (!finalFix && ctx.gateContext.requirementSpecs?.lastPhase !== true) ||
        payload === undefined ||
        payload.needsDesignChange !== undefined ||
        policy === undefined ||
        recordId === undefined
      )
        return null;
      const output = deliveryOf(payload, ctx.gateContext);
      const delivery = readDoerDelivery(output);
      const waivers = new Set(
        delivery.checks.flatMap((check) =>
          check.waiver === undefined || check.waiverBinding === undefined ? [] : [check.waiver.id],
        ),
      );
      const binding = completionBindingOf({
        conditionSetRevision: policy.revision,
        generation: ctx.run.generation ?? null,
        ...runDeliveries(ctx),
      });
      const subject = {
        binding,
        transition: 'approve_delivery' as const,
        targetAttempt: recordId,
        level: developerLevel.id,
        recordId,
        permittedWork: namedProofWork(ctx.gateContext),
      };
      const proof = readSavedRequirementProof(output, developerLevel.id, waivers);
      const parts = [
        ...(policy.sources.includes('requirement')
          ? [
              requirementCompletion({
                ...subject,
                requireBinding: true,
                result:
                  proof.outcome === 'saved'
                    ? proof.result
                    : {
                        checkId: REQUIREMENT_SPECS_CHECK_ID,
                        findings: [],
                        items: [],
                        notChecked: proof.reason,
                      },
              }),
            ]
          : []),
        ...(finalFix && policy.sources.includes('obligation')
          ? [
              recordedChecksCompletion({
                ...subject,
                checks: LEVEL_REGISTRY.checksOf(developerLevel.id).filter(
                  (check) => (check.completion?.source ?? 'obligation') === 'obligation',
                ),
                recorded: delivery.checks,
                waiverApplicability: waivers,
              }),
            ]
          : []),
      ];
      const assessment = assessCompletion({
        transition: subject.transition,
        targetAttempt: recordId,
        binding,
        conditions: parts.flatMap((part) => part.conditions ?? []),
        evidence: parts.flatMap((part) => part.evidence ?? []),
        authorizations: [],
      });
      if (assessment.eligible) return null;
      const handoff = { kind: 'handoff_incomplete' as const, assessment };
      const work = finalFix ? 'fix' : 'delivery';
      if (repairableHere(assessment))
        return {
          checkId: id,
          assessment,
          message: `This ${work} leaves what a requirement names unproved: ${completionHandoffReason(handoff)}. Write each named spec, and each named test under exactly the title named for it, in a spec named for it, only within the permitted files, then call \`${ctx.submitTool}\` again.`,
        };
      return {
        checkId: id,
        assessment,
        handoff,
        message: `The accepted ${work} retains an unresolved completion condition: ${completionHandoffReason(handoff)}. Use its owning correction.`,
      };
    },
  };
}

// Each run's own instance records every run of the checks in the run's validation record — its
// seconds, and whether a run kept on the same tree answered instead (developer-loop-speed-and-
// judge-convergence 2.6) — beside the judge's rounds. The contract's instance records nothing.
export class RepoChecksPassCheck implements RunBoundCompletionCheck {
  readonly id = 'developer.repo-checks-pass';
  readonly followUpBound = fixUpFollowUpBound;
  // The prepared budget (each command's own limit, the install's, a margin), under the operator's
  // ceiling `repoChecksTimeoutMs` (early-lint 1.4). The ceiling alone where no budget is told.
  readonly timeoutMs = async (
    ctx: CompletionLimitsContext,
    workspace?: CompletionWorkspace,
  ): Promise<number> => {
    const limits = completionLimits(ctx);
    const budget = await workspace?.verificationBudget?.(limits.completionIoTimeoutMs);
    return budget == null
      ? limits.repoChecksTimeoutMs
      : Math.min(budget, limits.repoChecksTimeoutMs);
  };

  constructor(
    private readonly validation?: ValidationRecordStore,
    private readonly recordAssessment?: IoCheckRun['recordAssessment'],
  ) {}

  forRun(run: IoCheckRun): RepoChecksPassCheck {
    return new RepoChecksPassCheck(run.validation, run.recordAssessment);
  }

  async check(
    ctx: CompletionContext,
    workspace: CompletionWorkspace,
    signal?: AbortSignal,
  ): Promise<CompletionFinding | null> {
    const started = Date.now();
    let result: VerificationResult;
    try {
      // The verifier's abort (its bound passed) reaches the runner: the commands' process group is
      // killed, and no late pass is recorded (early-lint-and-lint-limits 1.4).
      result = await workspace.verification(completionLimits(ctx).completionIoTimeoutMs, signal);
    } catch (error) {
      await this.record(started, false, 'unavailable');
      throw error;
    }
    const interpreted = interpretVerification(result);
    const outcome = recordedOutcome(interpreted);
    logRepoChecks(result, outcome, Date.now() - started);
    await this.record(started, result.reused !== undefined, outcome);
    const assessment = verificationCompletion({
      requireBinding: ctx.run.completionPolicy !== undefined,
      transition: 'finish_attempt',
      targetAttempt: ctx.run.activityRecordId ?? null,
      binding: completionBindingOf({
        conditionSetRevision: ctx.run.completionPolicy?.revision ?? null,
        generation: ctx.run.generation ?? null,
        ...runDeliveries(ctx),
        verificationProfile: 'completion',
        verificationFingerprint: result.inputFingerprint ?? result.reused?.key ?? null,
        ...(result.inputFingerprintParts && {
          verificationDigests: fingerprintDigests(result.inputFingerprintParts),
        }),
        tree: result.inputFingerprintParts?.tree ?? null,
        treeExclusion:
          result.inputFingerprintParts === undefined ? null : CHECK_FINGERPRINT_EXCLUSION,
        settings: result.inputFingerprintParts?.settings ?? null,
        environment: result.inputFingerprintParts?.env ?? null,
        commands: result.checks.map((check) => check.command),
      }),
      level: developerLevel.id,
      recordId: ctx.run.activityRecordId ?? null,
      interpretation: interpreted,
      result,
      permittedWork: authorizedFiles(ctx.gateContext),
    });
    if (ctx.run.completionPolicy?.sources.includes('verification') === true)
      await this.recordAssessment?.(assessment);
    if (interpreted.findings.length === 0 && assessment.eligible) return null;
    if (interpreted.findings.length === 0)
      return {
        checkId: this.id,
        assessment,
        handoff: { kind: 'handoff_incomplete', assessment },
        message: `The accepted report has no current execution proof: ${completionHandoffReason({ kind: 'handoff_incomplete', assessment })}`,
      };
    const handoff = { kind: 'handoff_incomplete' as const, assessment };
    const unavailable = interpreted.findings.some(
      (finding) => finding.action === 'environment_recovery',
    );
    const diagnosis = interpreted.findings.some((finding) => finding.action === 'diagnose');
    const failed = interpreted.findings.flatMap((finding) =>
      finding.check === null ? [] : [finding.check],
    );
    return {
      checkId: this.id,
      assessment,
      ...(unavailable ? { handoff } : {}),
      ...(!unavailable && diagnosis ? { handoffOnRepeat: handoff } : {}),
      message:
        `The repository checks have unresolved evidence:\n\n${failuresOf(failed)}\n\n` +
        `${interpreted.reason ?? 'Verification is unavailable.'}\n\n` +
        `Diagnose only the failing command within the accepted plan's scope. Repair an in-scope regression only when its cause is demonstrated. Diagnostic suggestions do not authorize edits to other files. ` +
        `Then call \`${ctx.submitTool}\` again so the report lists every file you changed.`,
    };
  }

  private async record(
    started: number,
    skipped: boolean,
    outcome: RepoCheckOutcome,
  ): Promise<void> {
    const validation = this.validation;
    if (validation === undefined) return;
    const now = Date.now();
    await validation.update((record) =>
      withRepoCheck(record, {
        judgeRound: nextJudgeRound(record),
        at: new Date(now).toISOString(),
        seconds: Math.round((now - started) / 100) / 10,
        skipped,
        outcome,
      }),
    );
  }
}

// The repository's checks as they came out (`developer.repo_checks.ran`, info): each command with
// its exit code, the whole run's duration, and per failing command the tail of its output as
// `evidence`, bounded and scrubbed. A throw is not logged here: the verifier's
// `completion.check.ran` carries it as unavailable, with its error.
function logRepoChecks(
  result: VerificationResult,
  outcome: RepoCheckOutcome,
  durationMs: number,
): void {
  getLogger().info(
    {
      outcome,
      durationMs,
      ...(result.reused !== undefined && { reusedFrom: result.reused.at }),
      ...(result.skipped !== undefined && { skipped: result.skipped }),
      checks: result.checks.map((check) => ({
        command: check.command,
        exitCode: check.exitCode,
        ok: check.ok,
        ...(check.timedOut === true && { timedOut: true }),
        ...(check.notRun !== undefined && { notRun: check.notRun }),
        ...(!check.ok && { evidence: failureEvidence(check.outputTail, FAILURE_TEXT_MAX) }),
      })),
    },
    'developer.repo_checks.ran',
  );
}

function recordedOutcome(result: VerificationInterpretation): RepoCheckOutcome {
  if (result.outcome === 'skipped') return 'nothing_to_run';
  if (result.outcome === 'unavailable') return 'unavailable';
  return result.findings.length === 0 ? 'passed' : 'failed';
}

function authorizedFiles(gate: unknown): string[] {
  if (!isRecord(gate) || !Array.isArray(gate['phaseFiles'])) return [];
  return gate['phaseFiles'].filter((file): file is string => typeof file === 'string');
}

function failuresOf(checks: readonly VerificationCheck[]): string {
  const text = checks
    .map((c) => `$ ${c.command} (exit ${String(c.exitCode)})\n${c.outputTail}`)
    .join('\n\n');
  return tail(text, FAILURE_TEXT_MAX);
}
